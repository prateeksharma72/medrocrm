import { domainEventEnvelopeSchema, type DomainEventEnvelope } from '@medro/shared';
import { Worker, type Job } from 'bullmq';
import type { Redis } from 'ioredis';
import type { TenantDb, TenantTransaction } from '../db/tenant-db.js';
import { newId, type Uuid } from '../ids/uuidv7.js';
import { runAsSystem } from '../tenant/tenant-context.js';
import { IdempotencyGuard, recordProcessed } from './idempotency.js';
import { queueNameFor, type ConsumerGroup } from './subscription-registry.js';

/**
 * The runtime every consumer group runs inside (ADR-03).
 *
 * A module supplies handlers keyed by event type; this wraps them with the four
 * things every consumer needs and none should re-implement:
 *
 *   1. Envelope validation — a malformed job fails immediately and loudly
 *      rather than half-executing a handler.
 *   2. Tenant scope — re-established from the envelope, so the handler talks to
 *      the database exactly as a request would (ADR-05).
 *   3. Idempotency — Redis claim, then the durable `processed_event` insert in
 *      the *same transaction* as the handler's writes. If the transaction rolls
 *      back, so does the record of having processed it, and the retry is real.
 *   4. Claim release on failure, so a retry is not mistaken for a duplicate.
 *
 * The handler's own writes and its processed-event row commit together. That is
 * what makes the effect exactly-once even though delivery is at-least-once: a
 * crash between "did the work" and "recorded that we did" is impossible,
 * because they are one commit.
 */
export type EventHandler = (
  event: DomainEventEnvelope,
  tx: TenantTransaction,
) => Promise<void>;

export interface ConsumerOptions {
  readonly group: ConsumerGroup;
  readonly handlers: Readonly<Record<string, EventHandler>>;
  readonly concurrency?: number;
}

export interface ConsumerStats {
  processed: number;
  skippedDuplicate: number;
  failed: number;
}

export class EventConsumer {
  private worker: Worker | undefined;
  readonly stats: ConsumerStats = {
    processed: 0,
    skippedDuplicate: 0,
    failed: 0,
  };

  private readonly guard: IdempotencyGuard;

  constructor(
    private readonly options: ConsumerOptions,
    private readonly db: TenantDb,
    private readonly redis: Redis,
  ) {
    this.guard = new IdempotencyGuard(redis);
  }

  start(): void {
    if (this.worker) return;
    this.worker = new Worker(
      queueNameFor(this.options.group),
      async (job: Job) => this.handle(job),
      {
        connection: this.redis,
        concurrency: this.options.concurrency ?? 4,
      },
    );
  }

  async stop(): Promise<void> {
    await this.worker?.close();
    this.worker = undefined;
  }

  /**
   * Processes one job. Public so tests can invoke it directly — including
   * invoking it twice with the same envelope to prove the second run is a
   * no-op, which is the property that matters and is awkward to observe
   * through a live worker.
   */
  async handle(job: Pick<Job, 'data'>): Promise<void> {
    const event = domainEventEnvelopeSchema.parse(job.data);
    const { group } = this.options;

    const handler = this.options.handlers[event.type];
    if (!handler) {
      // Subscribed to a type with no handler: a registration bug. Nothing to
      // retry, so record it as done rather than looping on the failed set.
      this.stats.skippedDuplicate += 1;
      return;
    }

    if ((await this.guard.claim(group, event.id)) === 'already-processed') {
      this.stats.skippedDuplicate += 1;
      return;
    }

    try {
      const done = await runAsSystem(
        event.tenantId as Uuid,
        `consumer:${group}`,
        (event.correlationId as Uuid) ?? newId(),
        async () =>
          this.db.transaction(`consumer:${group}:${event.type}`, async (tx) => {
            // Durable claim first: if a previous attempt committed, this
            // returns false and we leave without repeating its work.
            const first = await recordProcessed(tx.client, group, {
              id: event.id,
              tenantId: event.tenantId,
              type: event.type,
            });
            if (!first) return false;

            await handler(event, tx);
            return true;
          }),
      );

      if (done) {
        this.stats.processed += 1;
      } else {
        this.stats.skippedDuplicate += 1;
      }
      await this.guard.confirm(group, event.id);
    } catch (error) {
      // Release so BullMQ's retry is treated as a fresh attempt, not a dupe.
      await this.guard.release(group, event.id);
      this.stats.failed += 1;
      throw error;
    }
  }
}
