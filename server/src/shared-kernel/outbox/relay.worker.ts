import type { DomainEventEnvelope } from '@medro/shared';
import { Queue } from 'bullmq';
import type { Redis } from 'ioredis';
import type { PoolClient } from 'pg';
import type { TenantDb } from '../db/tenant-db.js';
import {
  queueNameFor,
  type ConsumerGroup,
  type SubscriptionRegistry,
} from './subscription-registry.js';

/**
 * The outbox relay (TAD 2.10, ADR-03).
 *
 * Polls every 500 ms, claims a batch with `FOR UPDATE SKIP LOCKED`, and
 * enqueues one BullMQ job per subscribed consumer group. That lock mode is what
 * lets every worker replica run this loop concurrently: each grabs a disjoint
 * set of rows and no one waits on anyone.
 *
 * The relay is deliberately cross-tenant — it drains one queue for the whole
 * installation — so it uses `unsafeCrossTenant`. Each *consumer* then runs
 * inside the tenant scope carried on the envelope.
 *
 * Ordering: rows are claimed by `created_at`, and because ids are UUIDv7 that
 * is also insertion order. Delivery is FIFO per poll, but two events published
 * milliseconds apart may still be processed out of order by a group running
 * concurrent workers. Handlers must not assume ordering — if a handler needs a
 * predecessor to have run, it checks state rather than trusting arrival order.
 *
 * Failure handling: enqueue failures leave the row `pending` with an incremented
 * attempt count, so the next poll retries. A row that cannot be enqueued after
 * MAX_ATTEMPTS is parked as `failed` and alerted on, rather than blocking the
 * batch behind it forever.
 */
const POLL_INTERVAL_MS = 500;
const BATCH_SIZE = 200;
const MAX_ATTEMPTS = 10;

export interface RelayMetrics {
  batches: number;
  eventsRelayed: number;
  jobsEnqueued: number;
  failures: number;
}

export class OutboxRelay {
  private readonly queues = new Map<ConsumerGroup, Queue>();
  private timer: NodeJS.Timeout | undefined;
  private running = false;
  private stopped = false;

  readonly metrics: RelayMetrics = {
    batches: 0,
    eventsRelayed: 0,
    jobsEnqueued: 0,
    failures: 0,
  };

  constructor(
    private readonly db: TenantDb,
    private readonly registry: SubscriptionRegistry,
    private readonly redis: Redis,
  ) {}

  private queueFor(group: ConsumerGroup): Queue {
    let queue = this.queues.get(group);
    if (!queue) {
      queue = new Queue(queueNameFor(group), {
        connection: this.redis,
        defaultJobOptions: {
          // Exponential backoff from 1s; the consumer is idempotent, so a retry
          // is always safe. Exhausted jobs stay in the failed set, which is our
          // DLQ, and are visible in the admin error queue (FR-10.1).
          attempts: 6,
          backoff: { type: 'exponential', delay: 1_000 },
          removeOnComplete: { age: 3_600, count: 10_000 },
          removeOnFail: false,
        },
      });
      this.queues.set(group, queue);
    }
    return queue;
  }

  start(): void {
    if (this.timer) return;
    this.stopped = false;
    const tick = (): void => {
      void this.drainOnce().finally(() => {
        if (!this.stopped) this.timer = setTimeout(tick, POLL_INTERVAL_MS);
      });
    };
    this.timer = setTimeout(tick, POLL_INTERVAL_MS);
  }

  async stop(): Promise<void> {
    this.stopped = true;
    if (this.timer) clearTimeout(this.timer);
    this.timer = undefined;
    await Promise.all([...this.queues.values()].map((queue) => queue.close()));
    this.queues.clear();
  }

  /**
   * One poll. Exposed so tests can drive the relay deterministically instead of
   * sleeping and hoping.
   */
  async drainOnce(): Promise<number> {
    if (this.running) return 0; // never overlap a slow batch with the next tick
    this.running = true;

    try {
      return await this.db.unsafeCrossTenant(
        'Outbox relay drains events for every tenant; each consumer then runs ' +
          'inside the tenant scope carried on the envelope.',
        async (client) => this.drainBatch(client),
      );
    } finally {
      this.running = false;
    }
  }

  private async drainBatch(client: PoolClient): Promise<number> {
    await client.query('BEGIN');
    try {
      // SKIP LOCKED: concurrent relays take disjoint batches instead of
      // serialising on the same head-of-queue rows.
      const { rows } = await client.query<OutboxRow>(
        `SELECT id, tenant_id, aggregate_type, aggregate_id, event_type,
                payload, actor_id, correlation_id, causation_id,
                occurred_at, attempts
           FROM outbox
          WHERE status = 'pending'
          ORDER BY created_at
          LIMIT $1
            FOR UPDATE SKIP LOCKED`,
        [BATCH_SIZE],
      );

      if (rows.length === 0) {
        await client.query('COMMIT');
        return 0;
      }

      const published: string[] = [];
      const failed: Array<{ id: string; error: string }> = [];

      for (const row of rows) {
        const envelope = toEnvelope(row);
        const groups = this.registry.subscribersOf(envelope.type);

        try {
          await Promise.all(
            groups.map((group) =>
              this.queueFor(group).add(envelope.type, envelope, {
                // The job id is what makes a relay retry harmless: re-adding
                // the same (group, event) is a no-op in BullMQ rather than a
                // second job. Belt to the consumer guard's braces.
                //
                // Hyphen, not colon: BullMQ rejects a colon in a custom job id
                // for the same reason it rejects one in a queue name — both go
                // into Redis keys it builds with `:` as its own separator. The
                // pair stays unique because an event id is a fixed-shape UUID,
                // so no (group, id) combination can spell another one.
                jobId: `${group}-${envelope.id}`,
              }),
            ),
          );
          // An event nobody subscribes to is published, not stuck — otherwise
          // the pending index fills with rows that will never be claimed.
          published.push(row.id);
          this.metrics.jobsEnqueued += groups.length;
        } catch (error) {
          failed.push({
            id: row.id,
            error: error instanceof Error ? error.message : String(error),
          });
        }
      }

      if (published.length > 0) {
        await client.query(
          `UPDATE outbox
              SET status = 'published', published_at = now()
            WHERE id = ANY($1::uuid[])`,
          [published],
        );
      }

      for (const failure of failed) {
        await client.query(
          `UPDATE outbox
              SET attempts = attempts + 1,
                  last_error = $2,
                  status = CASE WHEN attempts + 1 >= $3 THEN 'failed'
                                ELSE 'pending' END
            WHERE id = $1`,
          [failure.id, failure.error, MAX_ATTEMPTS],
        );
      }

      await client.query('COMMIT');

      this.metrics.batches += 1;
      this.metrics.eventsRelayed += published.length;
      this.metrics.failures += failed.length;
      return published.length;
    } catch (error) {
      await client.query('ROLLBACK').catch(() => {});
      throw error;
    }
  }
}

interface OutboxRow {
  id: string;
  tenant_id: string;
  aggregate_type: string;
  aggregate_id: string;
  event_type: string;
  payload: Record<string, unknown>;
  actor_id: string | null;
  correlation_id: string;
  causation_id: string | null;
  occurred_at: Date;
  attempts: number;
}

function toEnvelope(row: OutboxRow): DomainEventEnvelope {
  return {
    id: row.id,
    type: row.event_type,
    occurredAt: row.occurred_at.toISOString(),
    tenantId: row.tenant_id,
    aggregateType: row.aggregate_type,
    aggregateId: row.aggregate_id,
    actorId: row.actor_id,
    correlationId: row.correlation_id,
    causationId: row.causation_id,
    payload: row.payload,
  };
}
