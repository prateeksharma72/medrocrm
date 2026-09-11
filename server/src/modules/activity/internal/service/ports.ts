import { Injectable } from '@nestjs/common';
import { TenantDb } from '../../../../shared-kernel/db/tenant-db.js';
import { currentPartitionExists } from '../../../../shared-kernel/db/partitions.js';
import type { AccountPanel, AccountPanelProvider } from '../../../account/index.js';
import type { TaskCreator, TaskRequest } from '../../../pipeline/index.js';
import { ActivityService } from './activity.service.js';
import { TaskService } from './task.service.js';

/**
 * What `activity` provides to the two ports other modules declared.
 *
 * Both were built on Day 3 with no implementation behind them, which is the
 * test of whether the seams were real: neither `account` nor `pipeline` changes
 * at all to pick these up. The composition root binds them.
 */

/** The Account 360's timeline tab (FR-03.3, FR-05.1). */
@Injectable()
export class TimelineAccountPanel implements AccountPanelProvider {
  readonly key = 'timeline';

  constructor(private readonly activities: ActivityService) {}

  async panelFor(accountId: string): Promise<AccountPanel> {
    const items = await this.activities.recentForAccount(accountId, 20);

    return {
      key: this.key,
      items,
      summary: {
        count: items.length,
        lastActivityAt: items[0]?.occurredAt ?? null,
      },
    };
  }
}

/**
 * FR-04.9's onboarding tasks, now real.
 *
 * Until today this port was bound to a recorder that returned no ids, and a
 * MedroWorks win listed the tasks it wanted on the handoff summary without
 * creating any. This is the same interface, finally doing the work.
 *
 * It opens its own transaction rather than joining the caller's. The port was
 * declared without one — `pipeline` cannot hand a `TenantTransaction` across a
 * boundary without leaking the kernel's type into its contract — and the
 * trade-off is honest: a task set that failed to create leaves a won deal with
 * an empty onboarding list, which is visible and fixable, where a shared
 * transaction would have made a task failure roll back the close.
 */
@Injectable()
export class ActivityTaskCreator implements TaskCreator {
  constructor(
    private readonly db: TenantDb,
    private readonly tasks: TaskService,
  ) {}

  async createTasks(requests: readonly TaskRequest[]): Promise<readonly string[]> {
    if (requests.length === 0) return [];

    return this.db.transaction('activity.createTasks', async (tx) => {
      const ids: string[] = [];

      for (const request of requests) {
        const dueAt = new Date();
        dueAt.setUTCDate(dueAt.getUTCDate() + request.dueInDays);

        const { taskId } = await this.tasks.createInTransaction(tx, {
          title: request.title,
          type: request.template === 'onboarding' ? 'onboarding' : 'follow_up',
          assigneeId: request.assigneeId ?? tx.context.userId!,
          relatedType: request.relatedType,
          relatedId: request.relatedId,
          dueAt,
        });
        ids.push(taskId);
      }

      return ids;
    });
  }
}

/**
 * The startup guard (TAD 3.1).
 *
 * A partitioned table with no partition for the current month rejects every
 * INSERT. If the maintenance job has been failing quietly, the first anyone
 * would learn of it is a 500 on the first logged call of the month — and the
 * error ("no partition of relation activity found for row") does not read like
 * a scheduling problem to whoever is on call.
 *
 * So the app refuses to boot instead. A deployment that fails with a readable
 * sentence is a far better outcome than one that starts and then cannot record
 * anything, and the fix — run the maintenance job — is in the message.
 */
@Injectable()
export class PartitionGuard {
  constructor(private readonly db: TenantDb) {}

  async assertCurrentMonthPartitions(): Promise<void> {
    const missing = await this.db.unsafeCrossTenant(
      'The partition check reads the catalogue and has no tenant.',
      async (client) => {
        const absent: string[] = [];
        for (const table of ['activity', 'audit_event']) {
          if (!(await currentPartitionExists(client, table))) absent.push(table);
        }
        return absent;
      },
    );

    if (missing.length > 0) {
      throw new Error(
        `No partition covers the current month for: ${missing.join(', ')}. ` +
          'Every insert into those tables would fail. Run the partition ' +
          'maintenance job (ActivityJobs.maintainPartitions) before starting.',
      );
    }
  }
}
