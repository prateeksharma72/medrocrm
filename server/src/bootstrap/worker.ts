import { NestFactory } from '@nestjs/core';
import type { INestApplicationContext } from '@nestjs/common';
import type { Redis } from 'ioredis';
import { TenantDb } from '../shared-kernel/db/tenant-db.js';
import { EventConsumer, type EventHandler } from '../shared-kernel/outbox/consumer.js';
import { OutboxRelay } from '../shared-kernel/outbox/relay.worker.js';
import { SubscriptionRegistry } from '../shared-kernel/outbox/subscription-registry.js';
import { AccountEventHandlers, AccountJobs } from '../modules/account/index.js';
import { LeadEventHandlers, LeadJobs } from '../modules/lead/index.js';
import { PipelineEventHandlers } from '../modules/pipeline/index.js';
import { consumerGroup } from '../shared-kernel/outbox/subscription-registry.js';
import { AppModule } from './app.module.js';
import { REDIS } from '../shared-kernel/di/tokens.js';

/**
 * The worker tier (`MEDRO_ROLE=worker`).
 *
 * Same image and same code as the web tier (ADR-01) — it just boots an
 * application *context* rather than an HTTP listener, because a worker has no
 * routes and should not be reachable.
 *
 * Two things run here:
 *
 *   the outbox relay — polls the outbox and fans each row out to every
 *   subscribed consumer group (TAD 2.10);
 *
 *   one EventConsumer per group — each draining `cg-<group>`, each idempotent,
 *   each tenant-scoped from the envelope.
 *
 * A group with no handlers yet still gets a consumer. That is deliberate: the
 * relay enqueues by subscription, so a group nobody drains would accumulate a
 * backlog invisibly. An empty consumer drains and records the event as
 * processed, which is honest — nothing reacted to it — and keeps the queue
 * depth metric meaningful when handlers do arrive.
 */
export interface WorkerHandle {
  readonly context: INestApplicationContext;
  readonly relay: OutboxRelay;
  readonly consumers: readonly EventConsumer[];
  stop(): Promise<void>;
}

export async function startWorker(): Promise<WorkerHandle> {
  const context = await NestFactory.createApplicationContext(AppModule, {
    bufferLogs: false,
  });
  context.enableShutdownHooks();

  const relay = context.get(OutboxRelay);
  const registry = context.get(SubscriptionRegistry);
  const db = context.get(TenantDb);
  const redis = context.get<Redis>(REDIS);

  // One Redis connection per consumer, not one shared between them.
  //
  // A BullMQ Worker issues blocking reads (BZPOPMIN) that occupy the connection
  // until a job arrives, so a shared connection would let one idle group stall
  // every other group's polling — and closing any one queue would disconnect
  // the rest. `duplicate()` inherits the configured options, including the
  // `maxRetriesPerRequest: null` that blocking commands require.
  // Each module contributes the handlers for its own group. A group with no
  // handlers yet still gets a consumer: the relay enqueues by subscription, so
  // an undrained group would accumulate a backlog invisibly.
  const handlersByGroup = new Map<string, Record<string, EventHandler>>([
    [consumerGroup('lead'), context.get(LeadEventHandlers).handlers()],
    [consumerGroup('account'), context.get(AccountEventHandlers).handlers()],
    [consumerGroup('pipeline'), context.get(PipelineEventHandlers).handlers()],
  ]);

  const consumers = registry.allGroups().map(
    (group) =>
      new EventConsumer(
        { group, handlers: handlersByGroup.get(group) ?? {} },
        db,
        redis.duplicate(),
      ),
  );

  for (const consumer of consumers) consumer.start();
  relay.start();

  // The lead module's own scheduled work: the SLA sweep, the nurture reopen
  // and the bulk-action queue (FR-02.6, FR-02.8, FR-02.14).
  const leadJobs = context.get(LeadJobs);
  await leadJobs.start();

  // The account module's daily renewal sweep (FR-03.5): 90 days before a
  // subscription renews, it publishes SubscriptionRenewalDue and `pipeline`
  // opens the renewal deal.
  const accountJobs = context.get(AccountJobs);
  await accountJobs.start();

  console.log(
    `[worker] relay started; ${consumers.length} consumer group(s) draining`,
  );

  return {
    context,
    relay,
    consumers,
    async stop(): Promise<void> {
      await leadJobs.stop();
      await accountJobs.stop();
      await relay.stop();
      await Promise.all(consumers.map((consumer) => consumer.stop()));
      await context.close();
    },
  };
}
