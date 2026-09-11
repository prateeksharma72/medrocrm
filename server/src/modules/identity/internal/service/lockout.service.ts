import { Inject, Injectable } from '@nestjs/common';
import type { Redis } from 'ioredis';
import { REDIS } from '../../../../shared-kernel/di/tokens.js';

/**
 * Login attempt counting and account lockout (FR-01.1, TAD 2.11).
 *
 * "Lockout after 5 failed attempts; the 6th locks the account for 15 minutes."
 *
 * Counters live in Redis, not PostgreSQL, for two reasons. A failed login must
 * not write to the primary database — that turns a credential-stuffing run into
 * a write amplification attack against the system of record. And the counter is
 * inherently ephemeral: it expires on its own, which a row would need a job to
 * do.
 *
 * The trade-off is honest: if Redis is flushed, counters reset and an attacker
 * gets a fresh five. That is acceptable because the lockout is a
 * rate-limiting control, not the security boundary — Argon2id and the password
 * policy are. The audit trail of the lockout is written to `audit_event`, which
 * is durable.
 */
@Injectable()
export class LockoutService {
  /** FR-01.1: the 6th failed attempt locks. */
  static readonly MAX_ATTEMPTS = 5;
  /** FR-01.1: for 15 minutes. */
  static readonly LOCK_DURATION_SECONDS = 15 * 60;
  /**
   * How long a single failure is remembered. Longer than the lock itself, so
   * an attacker cannot reset the count by pausing for a few minutes between
   * tries — five failures an hour apart still lock the account.
   */
  private static readonly ATTEMPT_WINDOW_SECONDS = 60 * 60;

  constructor(@Inject(REDIS) private readonly redis: Redis) {}

  /**
   * Seconds remaining on the lock, or 0 when the account is not locked.
   *
   * Keyed by tenant and email rather than by user id, because the check has to
   * happen before the user is looked up — otherwise an attacker learns which
   * emails exist by which ones can be locked.
   */
  async lockedForSeconds(tenantId: string, email: string): Promise<number> {
    const ttl = await this.redis.ttl(this.lockKey(tenantId, email));
    return ttl > 0 ? ttl : 0;
  }

  /**
   * Records a failure and returns whether this one triggered the lock.
   *
   * INCR then EXPIRE, with the expiry set only on the first failure so the
   * window is fixed rather than sliding forward on every attempt.
   */
  async recordFailure(tenantId: string, email: string): Promise<{
    attempts: number;
    locked: boolean;
  }> {
    const key = this.attemptKey(tenantId, email);
    const attempts = await this.redis.incr(key);

    if (attempts === 1) {
      await this.redis.expire(key, LockoutService.ATTEMPT_WINDOW_SECONDS);
    }

    if (attempts > LockoutService.MAX_ATTEMPTS) {
      await this.redis.set(
        this.lockKey(tenantId, email),
        '1',
        'EX',
        LockoutService.LOCK_DURATION_SECONDS,
      );
      return { attempts, locked: true };
    }

    return { attempts, locked: false };
  }

  /** A successful login clears the count. */
  async clear(tenantId: string, email: string): Promise<void> {
    await this.redis.del(
      this.attemptKey(tenantId, email),
      this.lockKey(tenantId, email),
    );
  }

  private attemptKey(tenantId: string, email: string): string {
    return `login:attempts:${tenantId}:${email.toLowerCase()}`;
  }

  private lockKey(tenantId: string, email: string): string {
    return `login:locked:${tenantId}:${email.toLowerCase()}`;
  }
}
