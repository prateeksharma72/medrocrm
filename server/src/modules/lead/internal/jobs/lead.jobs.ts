import { Inject, Injectable } from '@nestjs/common';
import { Queue, Worker, type Job } from 'bullmq';
import type { Redis } from 'ioredis';
import { DomainEventType } from '@medro/shared';
import { AuditWriter } from '../../../../shared-kernel/audit/audit.writer.js';
import { TenantDb } from '../../../../shared-kernel/db/tenant-db.js';
import { REDIS } from '../../../../shared-kernel/di/tokens.js';
import {
  TenantDirectory,
  TENANT_DIRECTORY,
} from '../../../../shared-kernel/tenant/tenant-directory.js';
import { newId, type Uuid } from '../../../../shared-kernel/ids/uuidv7.js';
import { publish } from '../../../../shared-kernel/outbox/publish.js';
import { runAsSystem } from '../../../../shared-kernel/tenant/tenant-context.js';
import { BULK_QUEUE, BulkService, type BulkAction } from '../service/bulk.service.js';
import { LeadService } from '../service/lead.service.js';
import { SlaService } from '../service/sla.service.js';
import type { LeadStatus } from '../domain/lead-status.js';

/**
 * The lead module's background work.
 *
 * Three jobs, each a different shape of scheduling:
 *
 *   **SLA sweep** — a repeatable job every 30 seconds that fires due timers.
 *   Deliberately a sweep over the `sla_timer` table rather than one delayed job
 *   per timer. CLAUDE.md's rule is that the table is the durable record and the
 *   job is the trigger; a per-timer delayed job that Redis lost would be gone,
 *   whereas a sweep rebuilds from the rows every tick. It also gives FR-08.3's
 *   "missed runs are caught up after downtime without duplicating actions" for
 *   free — `fired_at` is the idempotency key.
 *
 *   **Nurture reopen** — a repeatable daily job. FR-02.6 says a nurtured lead
 *   "auto-reopens as New on that date", and the date is a calendar day, so
 *   polling daily is the honest granularity.
 *
 *   **Bulk** — a plain work queue, one job per bulk action (FR-02.14).
 */
export const SLA_SWEEP_QUEUE = 'lead-sla-sweep';
export const NURTURE_QUEUE = 'lead-nurture';

@Injectable()
export class LeadJobs {
  private readonly workers: Worker[] = [];
  private readonly queues: Queue[] = [];

  constructor(
    private readonly db: TenantDb,
    @Inject(REDIS) private readonly redis: Redis,
    private readonly sla: SlaService,
    private readonly leads: LeadService,
    private readonly bulk: BulkService,
    private readonly audit: AuditWriter,
    @Inject(TENANT_DIRECTORY) private readonly tenants: TenantDirectory,
  ) {}

  /** Called by the worker role at boot. */
  async start(): Promise<void> {
    await this.scheduleRepeatables();
    this.startSlaWorker();
    this.startNurtureWorker();
    this.startBulkWorker();
  }

  async stop(): Promise<void> {
    await Promise.all(this.workers.map((worker) => worker.close()));
    await Promise.all(this.queues.map((queue) => queue.close()));
    await this.bulk.close();
  }

  private async scheduleRepeatables(): Promise<void> {
    const slaQueue = this.queue(SLA_SWEEP_QUEUE);
    const nurtureQueue = this.queue(NURTURE_QUEUE);

    // FR-08.3 requires the scheduler to run at least every 5 minutes; 30
    // seconds is what makes an SLA breach land close to its actual deadline
    // rather than up to five minutes late.
    await slaQueue.add(
      'sweep',
      {},
      {
        repeat: { every: 30_000 },
        // A fixed job id means a redeploy re-registers the same repeatable
        // rather than accumulating a second one on every restart.
        jobId: 'sla-sweep',
        removeOnComplete: { count: 20 },
        removeOnFail: { count: 50 },
      },
    );

    await nurtureQueue.add(
      'reopen',
      {},
      {
        // 00:15 in IST, after midnight has passed for the primary market.
        repeat: { pattern: '15 0 * * *', tz: 'Asia/Kolkata' },
        jobId: 'nurture-reopen',
        removeOnComplete: { count: 20 },
        removeOnFail: { count: 50 },
      },
    );
  }

  /**
   * Fires due SLA timers (FR-02.8).
   *
   * The sweep is cross-tenant — it drains one table for the whole installation
   * — and each timer is then processed inside its own tenant scope, exactly
   * like the outbox relay.
   */
  private startSlaWorker(): void {
    const worker = new Worker(
      SLA_SWEEP_QUEUE,
      async () => this.sweepSlaTimers(),
      { connection: this.redis.duplicate(), concurrency: 1 },
    );

    this.workers.push(worker);
  }

  /**
   * Fires every due SLA timer, across every tenant.
   *
   * **Public because this is the scheduler's entry point**, and the entry point
   * is what has to be tested. The Day 4 finding was that a sweep tested only
   * through its inner helpers passed while doing nothing at all — the outer
   * function had no tenant scope, so RLS matched no rows and it reported
   * success. Every repeatable job now exposes the function the scheduler calls
   * (CLAUDE.md).
   */
  async sweepSlaTimers(): Promise<{ fired: number }> {
    let fired = 0;

    // A scope per tenant, then an ordinary query. Reading across tenants
    // first returned nothing — RLS matches no rows outside a scope — which
    // is why no SLA breach ever fired before this was fixed.
    for (const tenantId of this.tenants.all()) {
      await runAsSystem(tenantId, 'lead.slaSweep', newId(), async () => {
        const due = await this.sla.dueTimers();

        for (const timer of due) {
          await this.db.transaction('lead.slaFire', async (tx) => {
            // `markFired` is the idempotency guard: a timer already fired
            // or cancelled returns false and nothing else happens. That is
            // what makes the catch-up after downtime safe.
            const claimed = await this.sla.markFired(tx, timer.id);
            if (!claimed) return;
            // Counted on the claim, not on the breach: a 50% warning is a
            // timer that fired too, and a sweep reporting zero because every
            // due timer was a warning would read as "nothing happened".
            fired += 1;

            if (timer.kind === 'warning') {
              // 50% elapsed. No state change on the lead — this is purely
              // a nudge, and marking anything would make the breach timer
              // think it had been handled.
              await publish(tx, {
                type: DomainEventType.SlaBreached,
                aggregateType: 'lead',
                aggregateId: timer.leadId,
                payload: { leadId: timer.leadId, kind: 'warning' },
              });
              return;
            }

            const breached = await this.sla.recordBreach(tx, timer.leadId);
            if (!breached) return;

            await this.audit.write(tx, {
              action: 'update',
              objectType: 'lead',
              objectId: timer.leadId,
              after: { slaBreachedAt: new Date().toISOString() },
            });

            // The notification module (FR-13) consumes this and escalates
            // to the owner's manager. Published now even though nothing
            // listens yet, because the producer must not change when a
            // subscriber appears (ADR-03).
            await publish(tx, {
              type: DomainEventType.SlaBreached,
              aggregateType: 'lead',
              aggregateId: timer.leadId,
              payload: { leadId: timer.leadId, kind: 'breach' },
            });
          });
        }
      });
    }

    return { fired };
  }

  /**
   * Reopens nurtured leads whose revisit date has arrived (FR-02.6).
   *
   * "Nurture requires a date and auto-reopens as New on that date."
   */
  private startNurtureWorker(): void {
    const worker = new Worker(
      NURTURE_QUEUE,
      async () => this.reopenNurturedLeads(),
      { connection: this.redis.duplicate(), concurrency: 1 },
    );

    this.workers.push(worker);
  }

  /**
   * Reopens every nurtured lead whose revisit date has arrived, across every
   * tenant (FR-02.6).
   *
   * Public for the same reason `sweepSlaTimers` is: the scheduler's entry point
   * is the thing that has to be tested (CLAUDE.md).
   */
  async reopenNurturedLeads(): Promise<{ reopened: number }> {
    let reopened = 0;

    // A scope per tenant, then an ordinary query. The cross-tenant read this
    // replaced saw nothing: RLS matches no rows outside a scope, so no
    // nurtured lead ever reopened on its date.
    for (const tenantId of this.tenants.all()) {
      await runAsSystem(tenantId, 'lead.nurtureReopen', newId(), async () => {
        const due = await this.db.read('lead.nurtureDue', async ({ client }) =>
          client.query<{ id: string }>(
            `SELECT id FROM lead
              WHERE status = 'nurture'
                AND nurture_until <= current_date
                AND deleted_at IS NULL
              LIMIT 1000`,
          ),
        );

        for (const row of due.rows) {
          // Through the service, so the transition is validated by the same
          // state machine a human edit goes through — and so the audit entry
          // and the LeadStatusChanged event are written the same way.
          await this.leads.changeStatus(row.id, 'new');
          reopened += 1;
        }
      });
    }

    return { reopened };
  }

  /**
   * Bulk actions (FR-02.14).
   *
   * Each record is attempted independently and its outcome recorded, so one
   * lead in a refused status does not fail the other 499 — "partial failures
   * listed" is the requirement, not "all or nothing".
   */
  private startBulkWorker(): void {
    const worker = new Worker(
      BULK_QUEUE,
      async (job: Job<{ jobId: string; tenantId: string }>) => {
        const { jobId, tenantId } = job.data;

        await runAsSystem(tenantId as Uuid, 'lead.bulk', newId(), async () => {
          const claimed = await this.bulk.claim(jobId);
          // Another worker has it, or it has already run. Either way this
          // attempt does nothing, which is what makes a BullMQ retry safe.
          if (!claimed) return;

          for (const leadId of claimed.leadIds) {
            try {
              await this.applyBulkAction(claimed.action, leadId, claimed.params);
              await this.bulk.recordOutcome(jobId, { leadId, ok: true });
            } catch (error) {
              await this.bulk.recordOutcome(jobId, {
                leadId,
                ok: false,
                reason: error instanceof Error ? error.message : String(error),
              });
            }
          }

          await this.bulk.finish(jobId);
        });
      },
      { connection: this.redis.duplicate(), concurrency: 2 },
    );

    this.workers.push(worker);
  }

  private async applyBulkAction(
    action: BulkAction,
    leadId: string,
    params: Record<string, unknown>,
  ): Promise<void> {
    switch (action) {
      case 'assign':
        await this.leads.reassign(leadId, params.ownerId as Uuid);
        return;

      case 'status':
        await this.leads.changeStatus(leadId, params.status as LeadStatus, {
          unqualifiedReasonId: (params.unqualifiedReasonId as string) ?? null,
          nurtureUntil: (params.nurtureUntil as string) ?? null,
        });
        return;

      case 'tag':
        await this.leads.addTag(leadId, params.tagId as string);
        return;

      case 'delete':
        await this.leads.softDelete(leadId);
        return;
    }
  }

  private queue(name: string): Queue {
    const queue = new Queue(name, { connection: this.redis.duplicate() });
    this.queues.push(queue);
    return queue;
  }
}
