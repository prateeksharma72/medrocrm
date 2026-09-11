import { Inject, Injectable } from '@nestjs/common';
import { Queue, Worker } from 'bullmq';
import type { Redis } from 'ioredis';
import type { Pool } from 'pg';
import { DomainEventType } from '@medro/shared';
import { TenantDb } from '../../../../shared-kernel/db/tenant-db.js';
import {
  dropPartitionsOlderThan,
  ensureMonthlyPartitions,
} from '../../../../shared-kernel/db/partitions.js';
import { MIGRATE_POOL, REDIS } from '../../../../shared-kernel/di/tokens.js';
import {
  TenantDirectory,
  TENANT_DIRECTORY,
} from '../../../../shared-kernel/tenant/tenant-directory.js';
import { newId, type Uuid } from '../../../../shared-kernel/ids/uuidv7.js';
import { publish } from '../../../../shared-kernel/outbox/publish.js';
import { runAsSystem } from '../../../../shared-kernel/tenant/tenant-context.js';
import { TaskService } from '../service/task.service.js';

/**
 * The activity module's background work.
 *
 * **Partition maintenance** keeps `activity` and `audit_event` three months
 * ahead. An INSERT with no matching partition is an error, so a database that
 * rolls into an unprovisioned month stops accepting activity at midnight on the
 * 1st — a cron problem presenting as an outage. Three months of headroom means
 * the job can fail for weeks before anyone is affected, and the startup check
 * catches the case where it failed for longer than that.
 *
 * **Retention** drops audit partitions older than 36 months (FR-14.1's
 * three-year requirement). A DROP rather than a DELETE: removing three years of
 * rows would need a maintenance window and leave the table bloated.
 *
 * **Task reminders** sweep `task_reminder` rather than relying on one delayed
 * job per reminder. CLAUDE.md's rule — the table is the durable record, the job
 * is the trigger — and it is what makes a Redis flush survivable.
 */
export const PARTITION_QUEUE = 'activity-partitions';
export const REMINDER_QUEUE = 'activity-reminders';

/** FR-14.1: "audit entries retained for three years". */
export const AUDIT_RETENTION_MONTHS = 36;
export const PARTITION_MONTHS_AHEAD = 3;

@Injectable()
export class ActivityJobs {
  private readonly workers: Worker[] = [];
  private readonly queues: Queue[] = [];

  constructor(
    private readonly db: TenantDb,
    @Inject(REDIS) private readonly redis: Redis,
    private readonly tasks: TaskService,
    @Inject(TENANT_DIRECTORY) private readonly tenants: TenantDirectory,
    @Inject(MIGRATE_POOL) private readonly migratePool: Pool,
  ) {}

  async start(): Promise<void> {
    const partitionQueue = this.queue(PARTITION_QUEUE);
    const reminderQueue = this.queue(REMINDER_QUEUE);

    // 01:00 UTC daily — before the month rolls over anywhere we operate, and
    // well before anyone is working in India.
    await partitionQueue.add(
      'maintain',
      {},
      {
        repeat: { pattern: '0 1 * * *' },
        jobId: 'partition-maintenance',
        removeOnComplete: 50,
        removeOnFail: 200,
      },
    );

    // Every minute. A reminder that fires four minutes late is fine; one that
    // fires an hour late is not a reminder.
    await reminderQueue.add(
      'sweep',
      {},
      {
        repeat: { every: 60_000 },
        jobId: 'reminder-sweep',
        removeOnComplete: 100,
        removeOnFail: 500,
      },
    );

    this.workers.push(
      new Worker(PARTITION_QUEUE, async () => this.maintainPartitions(), {
        connection: this.redis.duplicate(),
        concurrency: 1,
      }),
      new Worker(REMINDER_QUEUE, async () => this.sweepReminders(), {
        connection: this.redis.duplicate(),
        concurrency: 1,
      }),
    );
  }

  async stop(): Promise<void> {
    await Promise.all(this.workers.map((worker) => worker.close()));
    await Promise.all(this.queues.map((queue) => queue.close()));
  }

  /**
   * Creates the coming months' partitions and drops expired audit ones.
   *
   * Exposed so a test can drive it, and so an operator can run it by hand after
   * a scheduler outage without waiting for 01:00.
   */
  async maintainPartitions(): Promise<{
    created: string[];
    dropped: string[];
  }> {
    // On the MIGRATE pool, not the app one.
    //
    // Creating a partition is DDL, and `crm_app` deliberately holds no CREATE
    // on the schema (TAD 3.9) — so this job running as the app role fails with
    // "permission denied for schema public" the first time it has real work to
    // do, which is the 1st of a month nobody provisioned.
    //
    // No tenant scope either: partitions are not tenant-specific, and routing
    // this through the tenant-scoped repository would be a lie about what it
    // touches.
    const client = await this.migratePool.connect();

    try {
      const activity = await ensureMonthlyPartitions(client, {
        table: 'activity',
        monthsAhead: PARTITION_MONTHS_AHEAD,
      });
      const audit = await ensureMonthlyPartitions(client, {
        table: 'audit_event',
        monthsAhead: PARTITION_MONTHS_AHEAD,
      });

      const dropped = await dropPartitionsOlderThan(
        client,
        'audit_event',
        AUDIT_RETENTION_MONTHS,
      );

      return { created: [...activity.created, ...audit.created], dropped };
    } finally {
      client.release();
    }
  }

  /**
   * Fires due task reminders (FR-05.4).
   *
   * `markReminderFired` is the idempotency guard: a reminder already claimed
   * returns false and nothing else happens, which is what makes catching up
   * after downtime safe rather than a burst of duplicate notifications.
   */
  async sweepReminders(): Promise<number> {
    let fired = 0;

    // A scope per tenant, then an ordinary query. Reading across tenants first
    // would return nothing: outside a scope RLS matches no rows for `crm_app`.
    for (const tenantId of this.tenants.all()) {
      await runAsSystem(tenantId, 'activity.reminderSweep', newId(), async () => {
        const due = await this.tasks.dueReminders();

        for (const reminder of due) {
          await this.db.transaction('activity.fireReminder', async (tx) => {
            const claimed = await this.tasks.markReminderFired(tx, reminder.id);
            if (!claimed) return;

            // The reminder becomes a notification through an event: `activity`
            // may not write `notification`'s table (ADR-03), and routing it
            // this way is also what lets a user's preferences decide the
            // channel without this module knowing they exist.
            await publish(tx, {
              type: DomainEventType.TaskCreated,
              aggregateType: 'task',
              aggregateId: reminder.taskId as Uuid,
              payload: {
                taskId: reminder.taskId,
                assigneeId: reminder.assigneeId,
                title: reminder.title,
                reminder: true,
              },
            });

            fired += 1;
          });
        }
      });
    }

    return fired;
  }

  private queue(name: string): Queue {
    const queue = new Queue(name, { connection: this.redis });
    this.queues.push(queue);
    return queue;
  }
}
