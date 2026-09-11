import type { DomainEventTypeName } from '@medro/shared';
import { Client, Pool } from 'pg';
import { Redis } from 'ioredis';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { createPool } from '../src/shared-kernel/db/pools.js';
import { TenantDb } from '../src/shared-kernel/db/tenant-db.js';
import { newId } from '../src/shared-kernel/ids/uuidv7.js';
import { runInTenantContext } from '../src/shared-kernel/tenant/tenant-context.js';
import { publish } from '../src/shared-kernel/outbox/publish.js';
import { OutboxRelay } from '../src/shared-kernel/outbox/relay.worker.js';
import { EventConsumer } from '../src/shared-kernel/outbox/consumer.js';
import {
  consumerGroup,
  queueNameFor,
  SubscriptionRegistry,
} from '../src/shared-kernel/outbox/subscription-registry.js';
import { Queue } from 'bullmq';

/**
 * The outbox pipeline end to end (ADR-03).
 *
 * What matters here is not that a message arrives — that is easy — but that the
 * two things we traded away RabbitMQ for still hold:
 *
 *   fan-out:  one published event reaches every subscribed group, without the
 *             producer knowing who they are;
 *   exactly-once effect: at-least-once delivery, plus an idempotent consumer,
 *             equals one effect. Proved by redelivering the same job and
 *             checking the handler's side effect happened once.
 */
/**
 * A synthetic event type. The pipeline is generic infrastructure, so this suite
 * deliberately does not use a real catalogue entry — it tests the machinery,
 * not any module's semantics.
 */
const TEST_EVENT = 'test.ThingHappened' as DomainEventTypeName;

describe.runIf(inject('containersAvailable'))(
  'outbox fan-out and idempotent consumption',
  () => {
  let pool: Pool;
  let relayPool: Pool;
  let db: TenantDb;
  let redis: Redis;
  let inspectRedis: Redis;
  let relay: OutboxRelay;
  const tenantId = newId();

  const leadGroup = consumerGroup('lead');
  const auditGroup = consumerGroup('audit');

  const registry = new SubscriptionRegistry()
    .register({ group: leadGroup, eventTypes: [TEST_EVENT] })
    .register({ group: auditGroup, eventTypes: [TEST_EVENT] })
    .seal();

  beforeAll(async () => {
    pool = createPool({
      connectionString: inject('databaseUrl'),
      role: 'app',
      runtime: 'worker',
    });
    db = new TenantDb(pool);
    redis = new Redis(inject('redisUrl'), { maxRetriesPerRequest: null });
    inspectRedis = new Redis(inject('redisUrl'), { maxRetriesPerRequest: null });

    const admin = new Client({ connectionString: inject('superuserUrl') });
    await admin.connect();
    await admin.query(`INSERT INTO tenant (id, name) VALUES ($1, 'Fanout Co')`, [
      tenantId,
    ]);
    // A side-effect table the handlers write to, so "did the work" is
    // observable rather than inferred.
    await admin.query(
      `CREATE TABLE IF NOT EXISTS handler_effect (
         id bigserial PRIMARY KEY,
         consumer_group text NOT NULL,
         event_id uuid NOT NULL,
         tenant_id uuid NOT NULL,
         written_at timestamptz NOT NULL DEFAULT now()
       )`,
    );
    await admin.query('GRANT SELECT, INSERT ON handler_effect TO crm_app');
    await admin.query(
      'GRANT USAGE, SELECT ON SEQUENCE handler_effect_id_seq TO crm_app',
    );
    await admin.end();

    // The relay gets its own pool on its own role. crm_app is RLS-bound and
    // cannot see another tenant's outbox rows — correctly — so a relay built on
    // it drains nothing at all. crm_relay carries BYPASSRLS and is granted
    // `outbox` and nothing else (ADR-03). Wiring it any other way here would
    // make this suite pass against a configuration that cannot work.
    relayPool = createPool({
      connectionString: inject('relayUrl'),
      role: 'relay',
      runtime: 'worker',
    });
    relay = new OutboxRelay(new TenantDb(relayPool), registry, redis);
  });

  afterAll(async () => {
    await relay.stop();
    await redis.quit();
    await inspectRedis.quit();
    await relayPool.end();
    await pool.end();
  });

  it('fans one event out to both subscribed groups', async () => {
    const event = await inTenant(async () =>
      db.transaction('publish', async (tx) =>
        publish(tx, {
          type: TEST_EVENT,
          aggregateType: 'thing',
          aggregateId: newId(),
          payload: { note: 'hello' },
        }),
      ),
    );

    // Nothing is queued until the relay runs — the publish is only a row.
    //
    // Depths and counts are compared as DELTAS. The outbox is one table shared
    // by every suite in the run, so "the queue is empty" and "the relay moved
    // exactly one row" are statements about the scheduler, not about fan-out.
    // What fan-out means is that THIS event reached both groups and neither
    // enqueue failed.
    const before = await queueDepth([leadGroup, auditGroup]);
    const enqueuedBefore = relay.metrics.jobsEnqueued;

    // Drain until THIS row is settled, rather than once.
    //
    // The outbox is one table shared by every suite in the run and the relay
    // claims oldest-first in batches of 200, so a single drain may never reach
    // a row published a moment ago. Looping is what the real relay does anyway;
    // the bound is only so a broken relay fails the test instead of hanging.
    let relayed = 0;
    for (let attempt = 0; attempt < 50; attempt += 1) {
      if ((await outboxRow(event.id)).status !== 'pending') break;
      relayed += await relay.drainOnce();
    }
    expect(relayed).toBeGreaterThanOrEqual(1);
    // No enqueue failure. Worth asserting explicitly: a relay that cannot build
    // a legal BullMQ job id parks every row as failed while still reporting a
    // batch, and the queue path is dead without anything else looking wrong.
    expect(relay.metrics.failures).toBe(0);
    // Exactly two jobs: one per group subscribed to THIS event type. The batch
    // may have carried other suites' rows, but this registry knows only
    // TEST_EVENT, so every other row fans out to nobody and contributes
    // nothing — which is itself the "no subscribers" behaviour the next test
    // covers.
    expect(relay.metrics.jobsEnqueued - enqueuedBefore).toBe(2);

    const after = await queueDepth([leadGroup, auditGroup]);
    expect(after['cg-lead']! - before['cg-lead']!).toBe(1);
    expect(after['cg-audit']! - before['cg-audit']!).toBe(1);

    // The row is settled, so the next poll does not re-enqueue it.
    const row = await outboxRow(event.id);
    expect(row.status).toBe('published');
    expect(row.published_at).not.toBeNull();

    // The settled row is not picked up again. Asserting "the next drain moves
    // nothing" would again assume this suite is alone in the database; what
    // matters is that THIS row is not relayed twice.
    await relay.drainOnce();
    expect((await outboxRow(event.id)).status).toBe('published');
  });

  it('marks an event with no subscribers published rather than retrying forever', async () => {
    const event = await inTenant(async () =>
      db.transaction('publish.orphan', async (tx) =>
        publish(tx, {
          type: 'test.NobodyListens',
          aggregateType: 'thing',
          aggregateId: newId(),
          payload: {},
        }),
      ),
    );

    await relay.drainOnce();
    expect((await outboxRow(event.id)).status).toBe('published');
  });

  it('processes each group exactly once, even when the job is redelivered', async () => {
    const event = await inTenant(async () =>
      db.transaction('publish.twice', async (tx) =>
        publish(tx, {
          type: TEST_EVENT,
          aggregateType: 'thing',
          aggregateId: newId(),
          payload: { attempt: 'first' },
        }),
      ),
    );

    await relay.drainOnce();

    const leadConsumer = makeConsumer(leadGroup);
    const auditConsumer = makeConsumer(auditGroup);

    // Deliver to both groups. Then deliver the identical job again — which is
    // what BullMQ does after a worker crash, a visibility timeout, or a retry.
    await leadConsumer.handle({ data: event });
    await auditConsumer.handle({ data: event });
    await leadConsumer.handle({ data: event });
    await auditConsumer.handle({ data: event });

    // Each group did its work once...
    expect(await effectCount(leadGroup, event.id)).toBe(1);
    expect(await effectCount(auditGroup, event.id)).toBe(1);
    // ...and both saw the event, which is the fan-out half of the property.
    expect(leadConsumer.stats.processed).toBe(1);
    expect(auditConsumer.stats.processed).toBe(1);
    expect(leadConsumer.stats.skippedDuplicate).toBe(1);
    expect(auditConsumer.stats.skippedDuplicate).toBe(1);
  });

  it('still dedupes when Redis has lost the claim', async () => {
    const event = await inTenant(async () =>
      db.transaction('publish.redis-loss', async (tx) =>
        publish(tx, {
          type: TEST_EVENT,
          aggregateType: 'thing',
          aggregateId: newId(),
          payload: {},
        }),
      ),
    );

    const consumer = makeConsumer(leadGroup);
    await consumer.handle({ data: event });
    expect(await effectCount(leadGroup, event.id)).toBe(1);

    // Simulate a flush or failover: the fast path forgets, and only
    // processed_event stands between us and a duplicate effect.
    await redis.flushall();

    await consumer.handle({ data: event });
    expect(await effectCount(leadGroup, event.id)).toBe(1);
  });

  it('rolls back the processed marker when the handler throws, so the retry is real', async () => {
    const event = await inTenant(async () =>
      db.transaction('publish.failing', async (tx) =>
        publish(tx, {
          type: TEST_EVENT,
          aggregateType: 'thing',
          aggregateId: newId(),
          payload: {},
        }),
      ),
    );

    let attempts = 0;
    const flaky = new EventConsumer(
      {
        group: leadGroup,
        handlers: {
          [TEST_EVENT]: async (envelope, tx) => {
            attempts += 1;
            if (attempts === 1) throw new Error('transient provider failure');
            await tx.client.query(
              `INSERT INTO handler_effect (consumer_group, event_id, tenant_id)
               VALUES ($1, $2, $3)`,
              [leadGroup, envelope.id, envelope.tenantId],
            );
          },
        },
      },
      db,
      redis,
    );

    await expect(flaky.handle({ data: event })).rejects.toThrow(/transient/);
    // The failed attempt left no trace: no effect, and no processed marker.
    expect(await effectCount(leadGroup, event.id)).toBe(0);
    expect(await processedCount(leadGroup, event.id)).toBe(0);

    // The retry runs for real and completes.
    await flaky.handle({ data: event });
    expect(attempts).toBe(2);
    expect(await effectCount(leadGroup, event.id)).toBe(1);
    expect(await processedCount(leadGroup, event.id)).toBe(1);
  });

  // --- helpers ------------------------------------------------------------

  function makeConsumer(group: ReturnType<typeof consumerGroup>): EventConsumer {
    return new EventConsumer(
      {
        group,
        handlers: {
          [TEST_EVENT]: async (envelope, tx) => {
            await tx.client.query(
              `INSERT INTO handler_effect (consumer_group, event_id, tenant_id)
               VALUES ($1, $2, $3)`,
              [group, envelope.id, envelope.tenantId],
            );
          },
        },
      },
      db,
      redis,
    );
  }

  function inTenant<T>(fn: () => Promise<T>): Promise<T> {
    return runInTenantContext(
      { tenantId, userId: newId(), correlationId: newId(), source: 'test' },
      fn,
    );
  }

  /**
   * Queue depths, read on a connection of this helper's own.
   *
   * Deliberately NOT the shared `redis` instance. Closing a BullMQ Queue closes
   * the connection it was handed, even one it does not own — so inspecting a
   * queue on the relay's connection would disconnect the relay, and its next
   * enqueue would fail for reasons that have nothing to do with the behaviour
   * under test. `inspectRedis` is opened once and closed in afterAll.
   */
  async function queueDepth(
    groups: ReturnType<typeof consumerGroup>[],
  ): Promise<Record<string, number>> {
    const depths: Record<string, number> = {};
    for (const group of groups) {
      const queue = new Queue(queueNameFor(group), { connection: inspectRedis });
      depths[queueNameFor(group)] = await queue.getWaitingCount();
    }
    return depths;
  }


  async function outboxRow(
    id: string,
  ): Promise<{ status: string; published_at: Date | null }> {
    const result = await inTenant(async () =>
      db.read('outbox.byId', async ({ client }) =>
        client.query<{ status: string; published_at: Date | null }>(
          'SELECT status, published_at FROM outbox WHERE id = $1',
          [id],
        ),
      ),
    );
    return result.rows[0]!;
  }

  async function effectCount(group: string, eventId: string): Promise<number> {
    const result = await inTenant(async () =>
      db.read('effect.count', async ({ client }) =>
        client.query<{ count: string }>(
          `SELECT count(*)::text AS count FROM handler_effect
            WHERE consumer_group = $1 AND event_id = $2`,
          [group, eventId],
        ),
      ),
    );
    return Number(result.rows[0]!.count);
  }

  async function processedCount(group: string, eventId: string): Promise<number> {
    const result = await inTenant(async () =>
      db.read('processed.count', async ({ client }) =>
        client.query<{ count: string }>(
          `SELECT count(*)::text AS count FROM processed_event
            WHERE consumer_group = $1 AND event_id = $2`,
          [group, eventId],
        ),
      ),
    );
    return Number(result.rows[0]!.count);
  }
  },
);
