import { Injectable } from '@nestjs/common';
import { DomainEventType } from '@medro/shared';
import { TenantDb, type TenantTransaction } from '../../../../shared-kernel/db/tenant-db.js';
import { newId, type Uuid } from '../../../../shared-kernel/ids/uuidv7.js';
import { publish } from '../../../../shared-kernel/outbox/publish.js';
import { encodeCursor, decodeCursor } from '../../../../shared-kernel/query/list-query.js';
import type { SecurityPrincipal } from '../../../../shared-kernel/security/principal.js';
import { AccessService } from '../../../identity/index.js';
import type { ActivityType, RelatedType } from '../../dto/activity.dto.js';

/**
 * The unified timeline (FR-05.1, FR-05.2).
 *
 * "One chronological timeline per lead, contact, account and opportunity;
 * newest first, 50 a page; filterable by type and user; system-generated
 * entries visually distinct."
 *
 * Three things shape the implementation:
 *
 * **`activity` is partitioned monthly by `occurred_at`.** The timeline reads
 * the newest rows of one record, which is the leading edge of one or two
 * partitions — so the hot data stays small however large the table gets, and
 * retention is a `DROP TABLE` rather than a delete of ten million rows.
 *
 * **The page is a UNION of two index-driven halves.** An activity belongs
 * primarily to one record (`activity.related_id`) and secondarily to others
 * through `activity_link` — a call with a contact is also a call about their
 * account. Composing that as `OR EXISTS (...)` would cost the index; two
 * queries that each use one, merged and re-sorted over 50 rows, does not.
 *
 * **A system entry is a flag, not a type.** FR-05.1 wants them visually
 * distinct, and a stage change is a `system` activity — but an auto-logged call
 * would be a `call` that is also system-generated. `is_system` also carries
 * real behaviour: `user_id IS NULL` on a system entry is exactly what stops it
 * counting as an SLA first touch (FR-02.8).
 */
export interface LogActivityInput {
  readonly type: ActivityType;
  readonly relatedType: RelatedType;
  readonly relatedId: string;
  readonly subject?: string | null | undefined;
  readonly body?: string | null | undefined;
  readonly outcome?: string | null | undefined;
  readonly durationSeconds?: number | null | undefined;
  readonly direction?: string | null | undefined;
  readonly occurredAt?: Date | undefined;
  readonly isSystem?: boolean | undefined;
  readonly userId?: string | null | undefined;
  readonly sourceEventId?: string | null | undefined;
  readonly metadata?: Record<string, unknown> | undefined;
  readonly alsoLinkTo?: ReadonlyArray<{
    relatedType: RelatedType;
    relatedId: string;
  }> | undefined;
}

export interface TimelineEntry {
  id: string;
  type: string;
  relatedType: string;
  relatedId: string;
  subject: string | null;
  body: string | null;
  isSystem: boolean;
  outcome: string | null;
  durationSeconds: number | null;
  direction: string | null;
  userId: string | null;
  metadata: Record<string, unknown>;
  occurredAt: Date;
  /** True when this row arrived through `activity_link` rather than directly. */
  linked: boolean;
}

export const TIMELINE_PAGE_SIZE = 50;

@Injectable()
export class ActivityService {
  constructor(
    private readonly db: TenantDb,
    private readonly access: AccessService,
  ) {}

  /** Logs an activity in its own transaction and publishes `ActivityLogged`. */
  async log(
    principal: SecurityPrincipal,
    input: LogActivityInput,
  ): Promise<{ activityId: Uuid; occurredAt: Date }> {
    this.access.requirePermission(principal, 'activity.write');

    return this.db.transaction('activity.log', async (tx) =>
      this.logInTransaction(tx, { ...input, userId: input.userId ?? principal.userId }),
    );
  }

  /**
   * Logs inside the caller's transaction.
   *
   * Used by task completion (FR-05.4 completes with an activity in one call)
   * and by the playbook applier, both of which must not leave a timeline entry
   * behind if their own write rolls back.
   */
  async logInTransaction(
    tx: TenantTransaction,
    input: LogActivityInput,
  ): Promise<{ activityId: Uuid; occurredAt: Date }> {
    const activityId = newId();
    const occurredAt = input.occurredAt ?? new Date();

    const inserted = await tx.client.query<{ id: string }>(
      `INSERT INTO activity
         (id, tenant_id, type, related_type, related_id, subject, body,
          is_system, outcome, duration_seconds, direction, user_id,
          source_event_id, metadata, occurred_at, created_at, created_by,
          updated_at, updated_by)
       VALUES ($1, $2, $3::activity_type, $4::related_type, $5, $6, $7, $8, $9,
               $10, $11, $12, $13, $14, $15, now(), $12, now(), $12)
       ON CONFLICT DO NOTHING
       RETURNING id`,
      [
        activityId,
        tx.context.tenantId,
        input.type,
        input.relatedType,
        input.relatedId,
        input.subject ?? null,
        input.body ?? null,
        input.isSystem ?? false,
        input.outcome ?? null,
        input.durationSeconds ?? null,
        input.direction ?? null,
        input.userId ?? null,
        input.sourceEventId ?? null,
        JSON.stringify(input.metadata ?? {}),
        occurredAt,
      ],
    );

    // `ON CONFLICT DO NOTHING` on `uq_activity_source_event`: a redelivered
    // event must not write a second timeline entry. Nothing inserted means the
    // entry already exists, and the caller has nothing left to do.
    if (inserted.rowCount === 0) {
      return { activityId, occurredAt };
    }

    for (const link of input.alsoLinkTo ?? []) {
      await tx.client.query(
        `INSERT INTO activity_link
           (activity_id, activity_at, tenant_id, related_type, related_id)
         VALUES ($1, $2, $3, $4::related_type, $5)
         ON CONFLICT DO NOTHING`,
        [activityId, occurredAt, tx.context.tenantId, link.relatedType, link.relatedId],
      );
    }

    // Published for every activity, system entries included: the SLA timer, the
    // account's last-activity stamp and the deal's stagnation flag all react to
    // it, and each decides for itself whether a system entry counts.
    await publish(tx, {
      type: DomainEventType.ActivityLogged,
      aggregateType: 'activity',
      aggregateId: activityId,
      payload: {
        activityId,
        activityType: input.type,
        relatedType: input.relatedType,
        relatedId: input.relatedId,
        userId: input.userId ?? null,
        isSystem: input.isSystem ?? false,
        outcome: input.outcome ?? null,
        occurredAt: occurredAt.toISOString(),
        // Lifted out of `metadata` onto the payload, because it is a fact a
        // consumer acts on rather than detail it might display: the mention
        // notification (FR-05.3, FR-13.1) is driven entirely by this list, and
        // burying it a level down made the whole chain a no-op that nothing
        // failed on.
        ...(Array.isArray(input.metadata?.mentions)
          ? { mentions: input.metadata.mentions }
          : {}),
      },
    });

    // A booked meeting is an engagement signal, and the lead score's
    // engagement bucket is defined in terms of one (FR-02.9, Appendix B). It
    // is published as a separate event rather than inferred from
    // `ActivityLogged` by the scoring handler, because "what counts as
    // engagement" is this module's judgement, not scoring's — and a system
    // entry never counts.
    if ((input.type === 'meeting' || input.type === 'demo') && !input.isSystem) {
      await publish(tx, {
        type: DomainEventType.EngagementRecorded,
        aggregateType: 'activity',
        aggregateId: activityId,
        payload: {
          targetType: input.relatedType,
          targetId: input.relatedId,
          kind: 'meeting_booked',
          activityId,
          occurredAt: occurredAt.toISOString(),
        },
      });
    }

    return { activityId, occurredAt };
  }

  /**
   * A page of the timeline (FR-05.1).
   *
   * Keyset on `(occurred_at, id)` rather than OFFSET: a timeline is appended to
   * constantly, and an offset page would shift under the reader.
   */
  async timeline(
    principal: SecurityPrincipal,
    relatedType: RelatedType,
    relatedId: string,
    options: {
      type?: string | undefined;
      userId?: string | undefined;
      cursor?: string | undefined;
      limit?: number | undefined;
    } = {},
  ): Promise<{ items: TimelineEntry[]; nextCursor: string | null }> {
    this.access.requirePermission(principal, 'activity.read');

    const pageSize = Math.min(Math.max(options.limit ?? TIMELINE_PAGE_SIZE, 1), 200);
    const [cursorAt, cursorId] = options.cursor
      ? decodeCursor(options.cursor)
      : [null, null];

    const rows = await this.db.read('activity.timeline', async ({ client }) =>
      client.query<{
        id: string;
        type: string;
        related_type: string;
        related_id: string;
        subject: string | null;
        body: string | null;
        is_system: boolean;
        outcome: string | null;
        duration_seconds: number | null;
        direction: string | null;
        user_id: string | null;
        metadata: Record<string, unknown>;
        occurred_at: Date;
        linked: boolean;
      }>(
        `(
           SELECT a.id, a.type::text, a.related_type::text, a.related_id,
                  a.subject, a.body, a.is_system, a.outcome, a.duration_seconds,
                  a.direction, a.user_id, a.metadata, a.occurred_at,
                  false AS linked
             FROM activity a
            WHERE a.tenant_id = current_setting('app.tenant_id')::uuid
              AND a.related_type = $1::related_type
              AND a.related_id = $2
              AND a.deleted_at IS NULL
              AND ($3::text IS NULL OR a.type::text = $3)
              AND ($4::uuid IS NULL OR a.user_id = $4)
              AND ($5::timestamptz IS NULL
                   OR a.occurred_at < $5
                   OR (a.occurred_at = $5 AND a.id < $6::uuid))
            ORDER BY a.occurred_at DESC, a.id DESC
            LIMIT $7
         )
         UNION ALL
         (
           SELECT a.id, a.type::text, a.related_type::text, a.related_id,
                  a.subject, a.body, a.is_system, a.outcome, a.duration_seconds,
                  a.direction, a.user_id, a.metadata, a.occurred_at,
                  true AS linked
             FROM activity_link l
             JOIN activity a
               ON a.id = l.activity_id AND a.occurred_at = l.activity_at
            WHERE l.tenant_id = current_setting('app.tenant_id')::uuid
              AND l.related_type = $1::related_type
              AND l.related_id = $2
              AND a.deleted_at IS NULL
              AND ($3::text IS NULL OR a.type::text = $3)
              AND ($4::uuid IS NULL OR a.user_id = $4)
              AND ($5::timestamptz IS NULL
                   OR a.occurred_at < $5
                   OR (a.occurred_at = $5 AND a.id < $6::uuid))
            ORDER BY a.occurred_at DESC, a.id DESC
            LIMIT $7
         )
         ORDER BY occurred_at DESC, id DESC
         LIMIT $7`,
        [
          relatedType,
          relatedId,
          options.type ?? null,
          options.userId ?? null,
          cursorAt,
          cursorId,
          pageSize + 1,
        ],
      ),
    );

    const page = rows.rows.slice(0, pageSize);
    const hasMore = rows.rows.length > pageSize;
    const last = page[page.length - 1];

    return {
      items: page.map((row) => ({
        id: row.id,
        type: row.type,
        relatedType: row.related_type,
        relatedId: row.related_id,
        subject: row.subject,
        body: row.body,
        isSystem: row.is_system,
        outcome: row.outcome,
        durationSeconds: row.duration_seconds,
        direction: row.direction,
        userId: row.user_id,
        metadata: row.metadata,
        occurredAt: row.occurred_at,
        linked: row.linked,
      })),
      nextCursor:
        hasMore && last ? encodeCursor(last.occurred_at, last.id) : null,
    };
  }

  /** The most recent activities across an account, for the 360 panel. */
  async recentForAccount(
    accountId: string,
    limit = 20,
  ): Promise<TimelineEntry[]> {
    const rows = await this.db.read('activity.forAccount', async ({ client }) =>
      client.query<{
        id: string;
        type: string;
        related_type: string;
        related_id: string;
        subject: string | null;
        body: string | null;
        is_system: boolean;
        user_id: string | null;
        occurred_at: Date;
      }>(
        `SELECT a.id, a.type::text, a.related_type::text, a.related_id,
                a.subject, a.body, a.is_system, a.user_id, a.occurred_at
           FROM activity a
          WHERE a.tenant_id = current_setting('app.tenant_id')::uuid
            AND a.related_type = 'account' AND a.related_id = $1
            AND a.deleted_at IS NULL
          UNION ALL
         SELECT a.id, a.type::text, a.related_type::text, a.related_id,
                a.subject, a.body, a.is_system, a.user_id, a.occurred_at
           FROM activity_link l
           JOIN activity a ON a.id = l.activity_id AND a.occurred_at = l.activity_at
          WHERE l.tenant_id = current_setting('app.tenant_id')::uuid
            AND l.related_type = 'account' AND l.related_id = $1
            AND a.deleted_at IS NULL
          ORDER BY occurred_at DESC
          LIMIT $2`,
        [accountId, limit],
      ),
    );

    return rows.rows.map((row) => ({
      id: row.id,
      type: row.type,
      relatedType: row.related_type,
      relatedId: row.related_id,
      subject: row.subject,
      body: row.body,
      isSystem: row.is_system,
      outcome: null,
      durationSeconds: null,
      direction: null,
      userId: row.user_id,
      metadata: {},
      occurredAt: row.occurred_at,
      linked: false,
    }));
  }
}
