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
import { SubscriptionService } from '../service/subscription.service.js';

/**
 * The account module's scheduled work (FR-03.5).
 *
 * One job: the daily renewal sweep. "Renewal pipeline entry created 90 days
 * prior to renewal date" — a calendar-day rule, so polling once a day is the
 * honest granularity, not a compromise.
 *
 * It publishes `SubscriptionRenewalDue` and stops there. Creating the renewal
 * opportunity is `pipeline`'s business and `pipeline`'s table (ADR-03), and its
 * consumer is where the "skip if one is already open" rule lives.
 */
export const RENEWAL_SWEEP_QUEUE = 'account-renewal-sweep';

@Injectable()
export class AccountJobs {
  private worker: Worker | null = null;
  private queue: Queue | null = null;

  constructor(
    private readonly db: TenantDb,
    @Inject(REDIS) private readonly redis: Redis,
    private readonly subscriptions: SubscriptionService,
    @Inject(TENANT_DIRECTORY) private readonly tenants: TenantDirectory,
  ) {}

  async start(): Promise<void> {
    this.queue = new Queue(RENEWAL_SWEEP_QUEUE, { connection: this.redis });

    // 02:00 UTC — 07:30 IST, before anyone is working, so a hundred renewal
    // deals do not appear in the middle of someone's morning.
    await this.queue.add(
      'sweep',
      {},
      {
        repeat: { pattern: '0 2 * * *' },
        // A fixed id means a redeploy re-registers the same repeatable rather
        // than accumulating a second one on every restart.
        jobId: 'renewal-sweep',
        removeOnComplete: 100,
        removeOnFail: 500,
      },
    );

    this.worker = new Worker(
      RENEWAL_SWEEP_QUEUE,
      async () => this.sweep(),
      { connection: this.redis.duplicate(), concurrency: 1 },
    );
  }

  async stop(): Promise<void> {
    await this.worker?.close();
    await this.queue?.close();
  }

  /**
   * Publishes a `SubscriptionRenewalDue` for every live subscription renewing
   * within the lead time. Exposed so a test can drive it without waiting a day.
   *
   * A scheduled job has no request and therefore no tenant context, so the
   * tenants with work are found first — the one narrow cross-tenant read every
   * sweep needs — and each is then processed inside its own scope. Same shape
   * as the lead module's nurture sweep.
   */
  async sweep(): Promise<number> {
    let published = 0;

    // A scope per tenant, then an ordinary query.
    //
    // The earlier shape read across tenants first and then processed each — and
    // read nothing, every time: outside a tenant scope every RLS policy
    // evaluates to NULL and `crm_app` sees zero rows, silently. No renewal deal
    // has ever been opened by this job.
    for (const tenantId of this.tenants.all()) {
      published += await runAsSystem(
        tenantId,
        'account.renewalSweep',
        newId(),
        async () =>
          this.db.transaction('subscription.renewalSweep', async (tx) =>
            this.subscriptions.publishDueRenewals(tx),
          ),
      );
    }

    return published;
  }
}
