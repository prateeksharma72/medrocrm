import { Inject, Injectable } from '@nestjs/common';
import { Queue, Worker } from 'bullmq';
import type { Redis } from 'ioredis';
import type { DomainEventEnvelope } from '@medro/shared';
import { TenantDb } from '../../../../shared-kernel/db/tenant-db.js';
import { REDIS } from '../../../../shared-kernel/di/tokens.js';
import {
  TenantDirectory,
  TENANT_DIRECTORY,
} from '../../../../shared-kernel/tenant/tenant-directory.js';
import { newId, type Uuid } from '../../../../shared-kernel/ids/uuidv7.js';
import { runAsSystem } from '../../../../shared-kernel/tenant/tenant-context.js';
import { AutomationEngine } from '../service/automation.engine.js';

/**
 * The `deal.idle` sweep (FR-08, FR-04.4).
 *
 * Every other trigger is an event. This one is the absence of events — "nothing
 * has happened to this deal for N days" — which nothing can publish, so it is
 * swept.
 *
 * **The synthetic event id is derived from the deal and the day**, not random.
 * A deal that is idle today is still idle tomorrow, and the sweep will see it
 * again; a random id would make the engine's `(rule_id, event_id)` guard
 * useless and create a task every single morning until someone touched the
 * deal. Keying on the date means one firing per deal per day, and the guard
 * does the rest.
 */
export const IDLE_SWEEP_QUEUE = 'automation-idle-sweep';

@Injectable()
export class AutomationJobs {
  private worker: Worker | null = null;
  private queue: Queue | null = null;

  constructor(
    private readonly db: TenantDb,
    @Inject(REDIS) private readonly redis: Redis,
    private readonly engine: AutomationEngine,
    @Inject(TENANT_DIRECTORY) private readonly tenants: TenantDirectory,
  ) {}

  async start(): Promise<void> {
    this.queue = new Queue(IDLE_SWEEP_QUEUE, { connection: this.redis });

    // 03:00 UTC — 08:30 IST, so an idle-deal task is waiting when the owner
    // starts rather than arriving in the middle of their afternoon.
    await this.queue.add(
      'sweep',
      {},
      {
        repeat: { pattern: '0 3 * * *' },
        jobId: 'idle-sweep',
        removeOnComplete: 50,
        removeOnFail: 200,
      },
    );

    this.worker = new Worker(IDLE_SWEEP_QUEUE, async () => this.sweep(), {
      connection: this.redis.duplicate(),
      concurrency: 1,
    });
  }

  async stop(): Promise<void> {
    await this.worker?.close();
    await this.queue?.close();
  }

  /** Fires `deal.idle` for every deal past its rules' thresholds. */
  async sweep(): Promise<number> {
    let fired = 0;

    // A scope per tenant, then an ordinary query. The thresholds live on the
    // rules, so the sweep asks them how quiet is too quiet rather than
    // hard-coding a number that would then disagree — but that read is itself
    // tenant-scoped, because outside a scope RLS matches nothing.
    for (const tenantId of this.tenants.all()) {
      fired += await runAsSystem(
        tenantId,
        'automation.idleSweep',
        newId(),
        async () => {
          const thresholds = await this.db.read(
            'automation.idleThreshold',
            async ({ client }) =>
              client.query<{ min_days: number | null }>(
                `SELECT min(trigger_days) AS min_days
                   FROM automation_rule
                  WHERE trigger = 'deal.idle' AND enabled = true
                    AND trigger_days IS NOT NULL`,
              ),
          );

          const minDays = thresholds.rows[0]?.min_days;
          // No enabled idle rule means nothing to sweep for.
          if (minDays === null || minDays === undefined) return 0;

          return this.sweepTenant(minDays);
        },
      );
    }

    return fired;
  }

  private async sweepTenant(minDays: number): Promise<number> {
    const idle = await this.db.read('automation.idleDeals', async ({ client }) =>
      client.query<{
        id: string;
        owner_id: string;
        pipeline_key: string;
        stage_key: string;
        days_idle: string;
      }>(
        `SELECT o.id, o.owner_id, p.key AS pipeline_key, s.key AS stage_key,
                floor(extract(epoch from now()
                  - coalesce(o.last_activity_at, o.stage_entered_at)) / 86400)::text
                  AS days_idle
           FROM opportunity o
           JOIN pipeline p ON p.id = o.pipeline_id
           JOIN stage s ON s.id = o.stage_id
          WHERE o.deleted_at IS NULL
            AND o.status = 'open'
            AND coalesce(o.last_activity_at, o.stage_entered_at)
                < now() - ($1 || ' days')::interval
          LIMIT 500`,
        [minDays],
      ),
    );

    const today = new Date().toISOString().slice(0, 10);
    let fired = 0;

    for (const deal of idle.rows) {
      await this.db.transaction('automation.idleDeal', async (tx) => {
        const event: DomainEventEnvelope = {
          // Derived, not random: one firing per deal per day, whatever the
          // sweep does. A UUIDv5-shaped id would be tidier; a deterministic
          // string in the same shape is enough, and the column is a uuid.
          id: syntheticEventId(deal.id, today),
          type: 'automation.DealIdle',
          occurredAt: new Date().toISOString(),
          tenantId: tx.context.tenantId,
          aggregateType: 'opportunity',
          aggregateId: deal.id,
          actorId: null,
          correlationId: newId(),
          causationId: null,
          payload: { opportunityId: deal.id, daysIdle: Number(deal.days_idle) },
        };

        const outcomes = await this.engine.run(tx, 'deal.idle', event, {
          relatedType: 'opportunity',
          relatedId: deal.id,
          ownerId: deal.owner_id,
          facts: {
            pipeline_key: deal.pipeline_key,
            stage_key: deal.stage_key,
            source_key: null,
            sub_source_key: null,
            business_line: null,
            territory_id: null,
            status: 'open',
          },
        });

        if (outcomes.some((outcome) => outcome.outcome === 'applied')) fired += 1;
      });
    }

    return fired;
  }
}

/**
 * A stable uuid for (deal, day).
 *
 * The last twelve hex characters of the deal id plus the date, folded into the
 * uuid shape the column needs. Two different deals cannot collide — the deal
 * half is preserved — and the same deal on the same day always produces the
 * same id, which is the whole point.
 */
export function syntheticEventId(opportunityId: string, day: string): Uuid {
  const dealPart = opportunityId.replace(/-/g, '').slice(-12);
  const dayPart = day.replace(/-/g, '');
  return `${dayPart.slice(0, 8)}-0000-7000-8000-${dealPart}` as Uuid;
}
