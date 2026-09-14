import { createHash } from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';
import type { Redis } from 'ioredis';
import { PROBLEM_CONTENT_TYPE } from '../errors/problem.js';

/**
 * Per-IP and per-token rate limits in Redis (NFR-04).
 *
 * Fixed one-minute windows, INCR + EXPIRE. A sliding log would be smoother at
 * the window edge; it would also cost a sorted-set write per request for a
 * limit whose job is to stop floods, not to meter fairly.
 *
 * Two keys, both checked:
 *   - **per IP** catches an unauthenticated flood and credential stuffing
 *     across many accounts (the per-account lockout, FR-01.5, catches one);
 *   - **per token** catches one authenticated client hammering the API from
 *     many addresses. The token is hashed: a raw bearer token as a Redis key
 *     would put credentials in `MONITOR` output and in a memory dump.
 *
 * **Fails open when Redis is down.** A rate limiter that takes the API offline
 * because its own store blinked is a self-inflicted outage; the failure is
 * logged, and the lockout and WAF still stand.
 *
 * Middleware, not a Nest guard: it has to run before authentication, or a
 * flood of invalid tokens would each cost a signature check and a session read.
 */
export interface RateLimitOptions {
  readonly perIpPerMinute: number;
  readonly perTokenPerMinute: number;
  /** Paths never limited — the load balancer's health probe. */
  readonly exempt: readonly string[];
  readonly onStoreError?: (error: unknown) => void;
}

export function rateLimitMiddleware(redis: Redis, options: RateLimitOptions) {
  return async (request: Request, response: Response, next: NextFunction): Promise<void> => {
    // `originalUrl`, not `path`: middleware mounted at the root sees the full
    // path, and a prefix match covers the probe's sub-routes.
    const path = request.originalUrl.split('?')[0] ?? '';
    if (options.exempt.some((prefix) => path === prefix || path.startsWith(`${prefix}/`))) return next();

    const window = Math.floor(Date.now() / 60_000);
    const resetSeconds = 60 - (Math.floor(Date.now() / 1000) % 60);
    const checks: Array<{ key: string; limit: number }> = [
      { key: `rl:ip:${request.ip ?? 'unknown'}:${window}`, limit: options.perIpPerMinute },
    ];

    const authorization = request.header('authorization');
    if (authorization?.toLowerCase().startsWith('bearer ')) {
      const digest = createHash('sha256').update(authorization.slice(7).trim()).digest('hex').slice(0, 32);
      checks.push({ key: `rl:tok:${digest}:${window}`, limit: options.perTokenPerMinute });
    }

    let counts: number[];
    try {
      const pipeline = redis.multi();
      for (const check of checks) pipeline.incr(check.key).expire(check.key, 120);
      const results = (await pipeline.exec()) ?? [];
      counts = checks.map((_, index) => Number(results[index * 2]?.[1] ?? 0));
    } catch (error) {
      options.onStoreError?.(error);
      return next();
    }

    const tightest = checks
      .map((check, index) => ({ ...check, count: counts[index]!, remaining: check.limit - counts[index]! }))
      .sort((a, b) => a.remaining - b.remaining)[0]!;

    response.setHeader('RateLimit-Limit', String(tightest.limit));
    response.setHeader('RateLimit-Remaining', String(Math.max(0, tightest.remaining)));
    response.setHeader('RateLimit-Reset', String(resetSeconds));

    if (tightest.count > tightest.limit) {
      response
        .status(429)
        .setHeader('Retry-After', String(resetSeconds))
        .setHeader('Content-Type', PROBLEM_CONTENT_TYPE)
        .end(
          JSON.stringify({
            type: 'https://errors.medro.dev/crm/rate-limited',
            title: 'Too many requests',
            status: 429,
            detail: `Try again in ${resetSeconds} seconds.`,
            instance: request.path,
            traceId: request.header('x-request-id'),
          }),
        );
      return;
    }

    next();
  };
}
