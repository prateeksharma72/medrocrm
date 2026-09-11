import { Inject, Injectable } from '@nestjs/common';
import { Queue, Worker } from 'bullmq';
import type { Redis } from 'ioredis';
import { TenantDb } from '../../../../shared-kernel/db/tenant-db.js';
import { REDIS } from '../../../../shared-kernel/di/tokens.js';
import {
  TenantDirectory,
  TENANT_DIRECTORY,
} from '../../../../shared-kernel/tenant/tenant-directory.js';
import { newId } from '../../../../shared-kernel/ids/uuidv7.js';
import { runAsSystem } from '../../../../shared-kernel/tenant/tenant-context.js';
import { MAIL_SENDER, type MailSender } from '../../dto/notification.contract.js';

/**
 * The email digest (FR-13.1).
 *
 * Every notification with an `email_due_at` in the past and no `emailed_at` is
 * collected per user and sent as one message. Urgent notifications get an
 * `email_due_at` of *now*, so they ride the next sweep — at most a minute
 * later — while everything else waits fifteen.
 *
 * **Grouping per user is the point.** Ten lead assignments in five minutes is
 * one email, not ten. A CRM that sends ten trains people to filter it, and then
 * the SLA breach gets filtered too.
 *
 * The rows are marked sent **before** the message goes out. That is the right
 * way round: a crash between the two sends a duplicate at worst, where marking
 * afterwards would lose the notification entirely on the same crash, and a
 * duplicate email is a nuisance while a missed SLA escalation is the failure
 * FR-02.8 exists to prevent.
 */
export const DIGEST_QUEUE = 'notification-digest';

@Injectable()
export class NotificationJobs {
  private worker: Worker | null = null;
  private queue: Queue | null = null;

  constructor(
    private readonly db: TenantDb,
    @Inject(REDIS) private readonly redis: Redis,
    @Inject(MAIL_SENDER) private readonly mail: MailSender,
    @Inject(TENANT_DIRECTORY) private readonly tenants: TenantDirectory,
  ) {}

  async start(): Promise<void> {
    this.queue = new Queue(DIGEST_QUEUE, { connection: this.redis });

    // Every minute. The fifteen-minute window is in `email_due_at`, not in the
    // sweep interval — polling every fifteen minutes would make an urgent
    // notification wait up to fifteen.
    await this.queue.add(
      'sweep',
      {},
      {
        repeat: { every: 60_000 },
        jobId: 'digest-sweep',
        removeOnComplete: 100,
        removeOnFail: 500,
      },
    );

    this.worker = new Worker(DIGEST_QUEUE, async () => this.sweep(), {
      connection: this.redis.duplicate(),
      concurrency: 1,
    });
  }

  async stop(): Promise<void> {
    await this.worker?.close();
    await this.queue?.close();
  }

  /** Sends every due digest. Returns how many emails went out. */
  async sweep(): Promise<number> {
    let sent = 0;

    // A scope per tenant, then an ordinary query. Reading across tenants first
    // returns nothing — outside a scope RLS matches no rows for `crm_app` — so
    // a digest written that way would send no email and report success.
    for (const tenantId of this.tenants.all()) {
      await runAsSystem(tenantId, 'notification.digest', newId(), async () => {
        const due = await this.db.read('notification.digestDue', async ({ client }) =>
          client.query<{ tenant_id: string; user_id: string; email: string }>(
            `SELECT DISTINCT n.tenant_id, n.user_id, u.email
               FROM notification n
               JOIN app_user u ON u.id = n.user_id
              WHERE n.emailed_at IS NULL
                AND n.email_due_at IS NOT NULL
                AND n.email_due_at <= now()
                AND u.status = 'active'
                AND u.deleted_at IS NULL
              LIMIT 500`,
          ),
        );

        for (const recipient of due.rows) {
          const message = await this.db.transaction(
            'notification.claimDigest',
            async (tx) => {
              // Claimed and returned in one statement: two workers sweeping at
              // once must not both email the same notifications.
              const claimed = await tx.client.query<{
                title: string;
                body: string | null;
                urgent: boolean;
              }>(
                `UPDATE notification
                    SET emailed_at = now()
                  WHERE user_id = $1
                    AND emailed_at IS NULL
                    AND email_due_at IS NOT NULL
                    AND email_due_at <= now()
                  RETURNING title, body, urgent`,
                [recipient.user_id],
              );

              return claimed.rows;
            },
          );

          // `continue`, not `return`: inside the per-recipient loop a return
          // would abandon everyone after the first user who had nothing due.
          if (message.length === 0) continue;

          const urgent = message.some((row) => row.urgent);
          const subject =
            message.length === 1
              ? message[0]!.title
              : `${message.length} updates in Medro CRM`;

          const body = message
            .map((row) => `• ${row.title}${row.body ? `\n  ${row.body}` : ''}`)
            .join('\n\n');

          await this.mail.send({
            to: recipient.email,
            subject: urgent ? `[Action needed] ${subject}` : subject,
            text: `${body}\n\n— Medro CRM`,
          });

          sent += 1;
        }
      });
    }

    return sent;
  }
}
