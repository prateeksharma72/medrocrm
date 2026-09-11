import { Inject, Injectable } from '@nestjs/common';
import type { Redis } from 'ioredis';
import { TenantDb, type TenantTransaction } from '../../../../shared-kernel/db/tenant-db.js';
import { REDIS } from '../../../../shared-kernel/di/tokens.js';
import { newId, type Uuid } from '../../../../shared-kernel/ids/uuidv7.js';
import type { SecurityPrincipal } from '../../../../shared-kernel/security/principal.js';
import {
  DIGEST_WINDOW_MINUTES,
  notificationDefinition,
  NOTIFICATION_CATALOGUE,
  type NotificationChannel,
} from '../../dto/notification.contract.js';

/**
 * Notifications (FR-13.1, FR-13.2).
 *
 * Two channels ship: in-app and email (CLAUDE.md cuts push and Slack). The
 * preference model still covers all four, so switching one on later is a row
 * rather than a migration.
 *
 * **Preferences are overrides, not rows per user.** The absence of a
 * `notification_preference` row means the catalogue default applies. The
 * alternative — a row per (user × event type × channel) — would need
 * back-filling every time a notification type is added, and the day someone
 * forgets, a whole category silently stops being delivered.
 *
 * **Urgency decides the digest, not the channel.** An SLA breach and an
 * @mention are emailed immediately (FR-13.1); everything else gets an
 * `email_due_at` fifteen minutes out, and the digest job collapses whatever
 * accumulated into one message.
 *
 * **The in-app stream is Redis pub/sub, not polling.** The SSE endpoint
 * subscribes to one channel per user, so a notification written by a worker
 * reaches a browser connected to a different web instance.
 */
export interface CreateNotificationInput {
  readonly userId: string;
  readonly eventType: string;
  readonly title: string;
  readonly body?: string | null | undefined;
  readonly relatedType?: string | null | undefined;
  readonly relatedId?: string | null | undefined;
  readonly sourceEventId?: string | null | undefined;
  /** Overrides the catalogue's urgency — used by a rule that says so. */
  readonly urgent?: boolean | undefined;
}

export interface NotificationRow {
  id: string;
  eventType: string;
  title: string;
  body: string | null;
  relatedType: string | null;
  relatedId: string | null;
  urgent: boolean;
  readAt: Date | null;
  createdAt: Date;
}

/** One Redis channel per user, so a stream carries only that user's events. */
export function streamChannelFor(tenantId: string, userId: string): string {
  return `notif:${tenantId}:${userId}`;
}

@Injectable()
export class NotificationService {
  constructor(
    private readonly db: TenantDb,
    @Inject(REDIS) private readonly redis: Redis,
  ) {}

  /**
   * Creates a notification inside the caller's transaction.
   *
   * In the transaction because the caller is almost always an event consumer:
   * the notification and the `processed_event` row commit together, so a
   * redelivery cannot produce a second copy and a failure cannot produce a
   * notification for work that rolled back.
   */
  async createInTransaction(
    tx: TenantTransaction,
    input: CreateNotificationInput,
  ): Promise<{ notificationId: Uuid | null }> {
    const definition = notificationDefinition(input.eventType);
    const urgent = input.urgent ?? definition?.urgent ?? false;

    const channels = await this.channelsFor(tx, input.userId, input.eventType);
    // Every channel switched off is a user saying "not this". Writing the row
    // anyway would put it in the bell they said not to ring.
    if (channels.length === 0) return { notificationId: null };

    const notificationId = newId();
    const emailDueAt = channels.includes('email')
      ? urgent
        ? new Date()
        : new Date(Date.now() + DIGEST_WINDOW_MINUTES * 60_000)
      : null;

    const inserted = await tx.client.query<{ id: string }>(
      `INSERT INTO notification
         (id, tenant_id, user_id, event_type, title, body, related_type,
          related_id, urgent, email_due_at, source_event_id)
       VALUES ($1, $2, $3, $4, $5, $6, $7::related_type, $8, $9, $10, $11)
       ON CONFLICT DO NOTHING
       RETURNING id`,
      [
        notificationId,
        tx.context.tenantId,
        input.userId,
        input.eventType,
        input.title,
        input.body ?? null,
        input.relatedType ?? null,
        input.relatedId ?? null,
        urgent,
        emailDueAt,
        input.sourceEventId ?? null,
      ],
    );

    // `uq_notification_source`: the same event notifying the same user twice is
    // a redelivery, not a second thing that happened.
    if (inserted.rowCount === 0) return { notificationId: null };

    if (channels.includes('in_app')) {
      // Published after the row is written but inside the transaction's
      // lifetime. A stream message for a notification that then rolled back
      // would show a toast for something that never happened — accepted here
      // because the alternative (publishing after commit) needs a second
      // durable step, and a spurious toast is cheaper than a lost one.
      await this.redis.publish(
        streamChannelFor(tx.context.tenantId, input.userId),
        JSON.stringify({
          id: notificationId,
          eventType: input.eventType,
          title: input.title,
          body: input.body ?? null,
          relatedType: input.relatedType ?? null,
          relatedId: input.relatedId ?? null,
          urgent,
          createdAt: new Date().toISOString(),
        }),
      );
    }

    return { notificationId };
  }

  /** The in-app list, newest first, with the unread count for the badge. */
  async list(
    principal: SecurityPrincipal,
    options: { unreadOnly?: boolean | undefined; limit?: number | undefined } = {},
  ): Promise<{ items: NotificationRow[]; unreadCount: number }> {
    const result = await this.db.read('notification.list', async ({ client }) =>
      client.query<{
        id: string;
        event_type: string;
        title: string;
        body: string | null;
        related_type: string | null;
        related_id: string | null;
        urgent: boolean;
        read_at: Date | null;
        created_at: Date;
        unread_count: string;
      }>(
        `SELECT n.id, n.event_type, n.title, n.body, n.related_type::text,
                n.related_id, n.urgent, n.read_at, n.created_at,
                count(*) FILTER (WHERE n.read_at IS NULL) OVER ()::text
                  AS unread_count
           FROM notification n
          WHERE n.tenant_id = current_setting('app.tenant_id')::uuid
            AND n.user_id = $1
            AND ($2::boolean IS NOT TRUE OR n.read_at IS NULL)
          ORDER BY n.created_at DESC
          LIMIT $3`,
        [principal.userId, options.unreadOnly ?? false, Math.min(options.limit ?? 50, 200)],
      ),
    );

    return {
      items: result.rows.map((row) => ({
        id: row.id,
        eventType: row.event_type,
        title: row.title,
        body: row.body,
        relatedType: row.related_type,
        relatedId: row.related_id,
        urgent: row.urgent,
        readAt: row.read_at,
        createdAt: row.created_at,
      })),
      unreadCount: Number(result.rows[0]?.unread_count ?? '0'),
    };
  }

  /** The badge on its own, for a client that only wants the number. */
  async unreadCount(principal: SecurityPrincipal): Promise<number> {
    const result = await this.db.read('notification.unread', async ({ client }) =>
      client.query<{ total: string }>(
        `SELECT count(*)::text AS total FROM notification
          WHERE user_id = $1 AND read_at IS NULL`,
        [principal.userId],
      ),
    );
    return Number(result.rows[0]?.total ?? '0');
  }

  async markRead(
    principal: SecurityPrincipal,
    notificationIds: readonly string[],
  ): Promise<number> {
    if (notificationIds.length === 0) return 0;

    return this.db.transaction('notification.markRead', async (tx) => {
      const updated = await tx.client.query(
        `UPDATE notification SET read_at = now()
          WHERE user_id = $1 AND read_at IS NULL
            AND id = ANY(ARRAY[${notificationIds
              .map((_, index) => `$${index + 2}`)
              .join(', ')}]::uuid[])`,
        [principal.userId, ...notificationIds],
      );
      return updated.rowCount ?? 0;
    });
  }

  async markAllRead(principal: SecurityPrincipal): Promise<number> {
    return this.db.transaction('notification.markAllRead', async (tx) => {
      const updated = await tx.client.query(
        `UPDATE notification SET read_at = now()
          WHERE user_id = $1 AND read_at IS NULL`,
        [principal.userId],
      );
      return updated.rowCount ?? 0;
    });
  }

  /** The catalogue with this user's effective setting for each channel. */
  async preferences(principal: SecurityPrincipal): Promise<
    Array<{
      eventType: string;
      label: string;
      urgent: boolean;
      channels: Record<NotificationChannel, boolean>;
    }>
  > {
    const overrides = await this.db.read('notification.preferences', async ({ client }) =>
      client.query<{ event_type: string; channel: string; enabled: boolean }>(
        `SELECT event_type, channel, enabled FROM notification_preference
          WHERE user_id = $1`,
        [principal.userId],
      ),
    );

    const byKey = new Map<string, boolean>();
    for (const row of overrides.rows) {
      byKey.set(`${row.event_type}:${row.channel}`, row.enabled);
    }

    return NOTIFICATION_CATALOGUE.map((entry) => ({
      eventType: entry.key,
      label: entry.label,
      urgent: entry.urgent,
      channels: {
        in_app: byKey.get(`${entry.key}:in_app`) ?? entry.defaultChannels.includes('in_app'),
        email: byKey.get(`${entry.key}:email`) ?? entry.defaultChannels.includes('email'),
        push: byKey.get(`${entry.key}:push`) ?? entry.defaultChannels.includes('push'),
        slack: byKey.get(`${entry.key}:slack`) ?? entry.defaultChannels.includes('slack'),
      },
    }));
  }

  async setPreference(
    principal: SecurityPrincipal,
    input: { eventType: string; channel: NotificationChannel; enabled: boolean },
  ): Promise<void> {
    await this.db.transaction('notification.setPreference', async (tx) => {
      await tx.client.query(
        `INSERT INTO notification_preference
           (id, tenant_id, user_id, event_type, channel, enabled)
         VALUES ($1, $2, $3, $4, $5, $6)
         ON CONFLICT (user_id, event_type, channel)
           DO UPDATE SET enabled = excluded.enabled, updated_at = now()`,
        [
          newId(),
          tx.context.tenantId,
          principal.userId,
          input.eventType,
          input.channel,
          input.enabled,
        ],
      );
    });
  }

  /**
   * The effective channels for one user and event type.
   *
   * The catalogue default, overridden by any preference row. Channels the MVP
   * cannot send on are filtered out here rather than at the send site, so a
   * `push` preference the user set survives until push exists.
   */
  private async channelsFor(
    tx: TenantTransaction,
    userId: string,
    eventType: string,
  ): Promise<NotificationChannel[]> {
    const definition = notificationDefinition(eventType);
    const defaults = definition?.defaultChannels ?? ['in_app'];

    const overrides = await tx.client.query<{ channel: string; enabled: boolean }>(
      `SELECT channel, enabled FROM notification_preference
        WHERE user_id = $1 AND event_type = $2`,
      [userId, eventType],
    );

    const effective = new Set<NotificationChannel>(defaults);
    for (const row of overrides.rows) {
      if (row.enabled) effective.add(row.channel as NotificationChannel);
      else effective.delete(row.channel as NotificationChannel);
    }

    return [...effective].filter(
      (channel) => channel === 'in_app' || channel === 'email',
    );
  }
}
