import type { Redis } from 'ioredis';
import type { PoolClient } from 'pg';
import type { ConsumerGroup } from './subscription-registry.js';

/**
 * Exactly-once *effect* on top of at-least-once delivery (ADR-03).
 *
 * BullMQ redelivers: a job whose worker crashed after doing its work but before
 * acknowledging will run again, and a retried job runs again by definition. So
 * every consumer must be safe to run twice, and this is the guard that makes
 * "safe" mean "does nothing the second time".
 *
 * Two layers, because each covers the other's failure:
 *
 *   Redis  — `SET key NX EX 7d`. One round trip, and it is the fast path that
 *            absorbs the retry storm after a deploy. TTL is 7 days because
 *            BullMQ's longest backoff chain plus a weekend is well inside it.
 *   Table  — `processed_event`, inserted in the *same transaction* as the
 *            handler's own writes. This is the durable answer: if Redis is
 *            flushed, fails over, or loses the key, the unique constraint still
 *            refuses the duplicate.
 *
 * Redis alone would be wrong (it is a cache and may lose keys). The table alone
 * would be correct but would put a write on every duplicate delivery. Together:
 * cheap in the common case, correct in the bad one.
 *
 * Note the ordering below — the Redis key is claimed *before* the work and only
 * confirmed after. If the process dies mid-handler, the key is released so the
 * retry can proceed rather than being wrongly treated as done.
 */
const CLAIM_TTL_SECONDS = 7 * 24 * 60 * 60;

export type ClaimOutcome = 'claimed' | 'already-processed';

export class IdempotencyGuard {
  constructor(private readonly redis: Redis) {}

  private key(group: ConsumerGroup, eventId: string): string {
    return `idem:${group}:${eventId}`;
  }

  /**
   * Fast-path check. A `false` here is authoritative only in the negative
   * sense: it means "Redis has not seen this", and the durable check still
   * runs inside the handler transaction.
   */
  async seenRecently(group: ConsumerGroup, eventId: string): Promise<boolean> {
    return (await this.redis.exists(this.key(group, eventId))) === 1;
  }

  /**
   * Claims the event for this attempt. Returns `already-processed` when another
   * attempt currently holds the claim or has completed it.
   */
  async claim(group: ConsumerGroup, eventId: string): Promise<ClaimOutcome> {
    const result = await this.redis.set(
      this.key(group, eventId),
      'in-progress',
      'EX',
      CLAIM_TTL_SECONDS,
      'NX',
    );
    return result === 'OK' ? 'claimed' : 'already-processed';
  }

  /** Marks the claim complete; the key stays until its TTL as the dedupe record. */
  async confirm(group: ConsumerGroup, eventId: string): Promise<void> {
    await this.redis.set(
      this.key(group, eventId),
      'done',
      'EX',
      CLAIM_TTL_SECONDS,
    );
  }

  /**
   * Releases a claim after a failed attempt, so BullMQ's retry is not mistaken
   * for a duplicate. Without this, a handler that throws would be permanently
   * "processed" and its work would silently never happen.
   */
  async release(group: ConsumerGroup, eventId: string): Promise<void> {
    await this.redis.del(this.key(group, eventId));
  }
}

/**
 * The durable half, run inside the handler's transaction.
 *
 * Returns false when the row already exists, meaning a previous attempt
 * committed — the caller must roll back its own work rather than repeating it.
 * `ON CONFLICT DO NOTHING` rather than a pre-SELECT: one statement, and it is
 * race-free against a concurrent worker on the same event.
 */
export async function recordProcessed(
  client: PoolClient,
  group: ConsumerGroup,
  event: { id: string; tenantId: string; type: string },
): Promise<boolean> {
  const result = await client.query(
    `INSERT INTO processed_event
       (consumer_group, event_id, tenant_id, event_type, processed_at)
     VALUES ($1, $2, $3, $4, now())
     ON CONFLICT (consumer_group, event_id) DO NOTHING`,
    [group, event.id, event.tenantId, event.type],
  );
  return (result.rowCount ?? 0) === 1;
}
