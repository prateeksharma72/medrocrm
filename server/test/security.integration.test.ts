import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { inject } from 'vitest';
import { ModulesContainer } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { Redis } from 'ioredis';
import { newId, type Uuid } from '../src/shared-kernel/ids/uuidv7.js';
import { rateLimitMiddleware } from '../src/shared-kernel/http/rate-limit.js';
import { currentRequestId, requestIdMiddleware } from '../src/shared-kernel/http/request-context.js';
import { RequestAwareLogger } from '../src/shared-kernel/http/request-logger.js';
import { ProblemDetailsFilter } from '../src/shared-kernel/errors/problem-details.filter.js';
import { readSecurityConfig } from '../src/bootstrap/security-config.js';
import { ROLE, SEEDED_TENANT, seedUser } from './support/identity-fixture.js';

/**
 * NFR-04 — the production security pass: headers, CORS, rate limits, input
 * validation on every route, no internals in errors, request ids in logs.
 *
 * The real web application, booted on an ephemeral port, with the real
 * middleware chain. Where a property is about ONE component (the limiter, the
 * logger) it is also tested directly, so a failure names the component.
 */
const PASSWORD = 'Correct-Horse-Battery-9!';

describe.runIf(inject('containersAvailable'))('security: NFR-04', () => {
  let app: NestExpressApplication;
  let base: string;
  let token: string;
  let redis: Redis;

  beforeAll(async () => {
    Object.assign(process.env, {
      NODE_ENV: 'production',
      MEDRO_ROLE: 'web',
      DATABASE_URL: inject('databaseUrl'),
      DATABASE_MIGRATE_URL: inject('migrateUrl'),
      DATABASE_RELAY_URL: inject('relayUrl'),
      REDIS_URL: inject('redisUrl'),
      JWT_SECRET: 'security-suite-secret-that-is-long-enough-000',
      DEFAULT_TENANT_ID: SEEDED_TENANT,
      CORS_ORIGINS: 'https://crm.medro.test',
      RATE_LIMIT_PER_IP_PER_MINUTE: '100000',
      RATE_LIMIT_PER_TOKEN_PER_MINUTE: '100000',
      SMTP_HOST: '',
    });

    const { createWebApp } = await import('../src/bootstrap/web.js');
    app = await createWebApp();
    await app.listen(0, '127.0.0.1');
    base = `${await app.getUrl()}/api/v1`.replace('[::1]', '127.0.0.1');
    redis = new Redis(inject('redisUrl'), { maxRetriesPerRequest: null });

    const email = `security.admin.${newId().slice(-8)}@medro.test`;
    await seedUser({ email, roleId: ROLE.superAdmin, password: PASSWORD });
    const login = await fetch(`${base}/auth/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email, password: PASSWORD }),
    });
    expect(login.status).toBe(200);
    token = ((await login.json()) as { accessToken: string }).accessToken;
  }, 180_000);

  afterAll(async () => {
    await redis?.quit();
    await app?.close();
  });

  const authed = (path: string, init: RequestInit = {}) =>
    fetch(`${base}${path}`, {
      ...init,
      headers: { authorization: `Bearer ${token}`, ...(init.headers as Record<string, string> | undefined) },
    });

  // --- headers -------------------------------------------------------------

  it('NFR-04: helmet sets a locked-down CSP and removes the framework banner', async () => {
    const response = await fetch(`${base}/health`);
    expect(response.headers.get('content-security-policy')).toContain("default-src 'none'");
    expect(response.headers.get('content-security-policy')).toContain("frame-ancestors 'none'");
    expect(response.headers.get('x-content-type-options')).toBe('nosniff');
    expect(response.headers.get('strict-transport-security')).toContain('max-age=31536000');
    expect(response.headers.get('x-powered-by')).toBeNull();
  });

  // --- CORS ------------------------------------------------------------------

  it('NFR-04: CORS answers only origins on the allowlist', async () => {
    const preflight = (origin: string) =>
      fetch(`${base}/quotes`, {
        method: 'OPTIONS',
        headers: { origin, 'access-control-request-method': 'POST' },
      });

    const allowed = await preflight('https://crm.medro.test');
    expect(allowed.headers.get('access-control-allow-origin')).toBe('https://crm.medro.test');

    const denied = await preflight('https://evil.example');
    expect(denied.headers.get('access-control-allow-origin')).toBeNull();
  });

  it('NFR-04: a wildcard or malformed CORS origin is refused at boot', () => {
    expect(() => readSecurityConfig({ NODE_ENV: 'production', CORS_ORIGINS: '*' })).toThrow(/wildcard/);
    expect(() => readSecurityConfig({ NODE_ENV: 'production', CORS_ORIGINS: 'crm.medro.test' })).toThrow();
    expect(readSecurityConfig({ NODE_ENV: 'production' }).corsOrigins).toEqual([]);
  });

  // --- request id and errors -----------------------------------------------

  it('NFR-04: every response carries a request id, honoured when sane and echoed as traceId', async () => {
    const minted = await fetch(`${base}/health`);
    expect(minted.headers.get('x-request-id')).toMatch(/^[0-9a-f-]{36}$/);

    const given = await authed('/quotes/not-a-uuid', { headers: { 'x-request-id': 'lb-trace-12345678' } });
    expect(given.headers.get('x-request-id')).toBe('lb-trace-12345678');
    const problem = (await given.json()) as { traceId: string; status: number };
    expect(problem.traceId).toBe('lb-trace-12345678');

    const hostile = await fetch(`${base}/health`, { headers: { 'x-request-id': 'x' } });
    expect(hostile.headers.get('x-request-id')).not.toBe('x');
  });

  it('NFR-04: a non-UUID id is a 400 naming the field, not a database error', async () => {
    const response = await authed('/quotes/not-a-uuid');
    expect(response.status).toBe(400);
    expect(response.headers.get('content-type')).toContain('application/problem+json');
    expect(await response.json()).toMatchObject({ errors: [{ field: 'id', code: 'invalid_uuid' }] });
  });

  it('NFR-04: malformed JSON is a 400 problem document', async () => {
    const response = await authed('/quotes', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{"broken": ',
    });
    expect(response.status).toBe(400);
    const body = await response.text();
    expect(body).not.toMatch(/at .*\.(js|ts):\d+/);
  });

  it('NFR-04: an unexpected error exposes no message, stack or detail', () => {
    const sent: { status?: number; body?: Record<string, unknown> } = {};
    const response = {
      status(code: number) { sent.status = code; return this; },
      setHeader() { return this; },
      json(body: Record<string, unknown>) { sent.body = body; return this; },
    };
    const host = {
      switchToHttp: () => ({
        getResponse: () => response,
        getRequest: () => ({ url: '/api/v1/x', header: () => 'trace-abcdefgh' }),
      }),
    };
    vi.spyOn(console, 'error').mockImplementation(() => undefined);

    new ProblemDetailsFilter().catch(
      new Error('password authentication failed for postgres://crm_app:secret@db'),
      host as never,
    );

    expect(sent.status).toBe(500);
    expect(JSON.stringify(sent.body)).not.toMatch(/secret|postgres|Error:|stack/);
    expect(sent.body).toEqual({
      type: 'https://errors.medro.dev/crm/internal',
      title: 'Internal server error',
      status: 500,
      instance: '/api/v1/x',
      traceId: 'trace-abcdefgh',
    });
  });

  it('NFR-04: log lines written during a request carry its request id', () => {
    const lines: string[] = [];
    const spy = vi.spyOn(process.stdout, 'write').mockImplementation((chunk: unknown) => {
      lines.push(String(chunk));
      return true;
    });
    const logger = new RequestAwareLogger({ json: true });
    const request = { header: () => 'req-abcdef123456', headers: {} } as never;
    const response = { setHeader: () => undefined } as never;

    requestIdMiddleware(request, response, () => {
      expect(currentRequestId()).toBe('req-abcdef123456');
      logger.log('quote sent', 'QuoteService');
      logger.log({ msg: 'structured', quoteId: 'q1' }, 'QuoteService');
    });
    spy.mockRestore();

    const written = lines.join('');
    expect(written).toContain('[req req-abcdef123456] quote sent');
    expect(written).toContain('"requestId":"req-abcdef123456"');
  });

  // --- rate limits ---------------------------------------------------------

  const fakeExchange = (ip: string, authorization?: string) => {
    const headers: Record<string, string> = {};
    const result: { status?: number; ended?: boolean; next?: boolean } = {};
    const request = {
      ip,
      path: '/api/v1/quotes',
      originalUrl: '/api/v1/quotes',
      header: (name: string) => (name === 'authorization' ? authorization : undefined),
    };
    const response = {
      setHeader: (name: string, value: string) => { headers[name.toLowerCase()] = value; return response; },
      status: (code: number) => { result.status = code; return response; },
      end: () => { result.ended = true; return response; },
    };
    return { request: request as never, response: response as never, headers, result, next: () => { result.next = true; } };
  };

  it('NFR-04: the per-IP limit returns 429 with Retry-After once exceeded', async () => {
    const limiter = rateLimitMiddleware(redis, { perIpPerMinute: 3, perTokenPerMinute: 1000, exempt: [] });
    const ip = `10.9.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}-${newId().slice(-6)}`;

    for (let i = 0; i < 3; i += 1) {
      const exchange = fakeExchange(ip);
      await limiter(exchange.request, exchange.response, exchange.next);
      expect(exchange.result.next).toBe(true);
    }
    const blocked = fakeExchange(ip);
    await limiter(blocked.request, blocked.response, blocked.next);
    expect(blocked.result.status).toBe(429);
    expect(Number(blocked.headers['retry-after'])).toBeGreaterThan(0);
    expect(blocked.result.next).toBeUndefined();
  });

  it('NFR-04: the per-token limit follows the token across IP addresses', async () => {
    const limiter = rateLimitMiddleware(redis, { perIpPerMinute: 1000, perTokenPerMinute: 2, exempt: [] });
    const bearer = `Bearer token-${newId()}`;

    for (const ip of ['10.0.0.1', '10.0.0.2']) {
      const exchange = fakeExchange(`${ip}-${newId().slice(-6)}`, bearer);
      await limiter(exchange.request, exchange.response, exchange.next);
      expect(exchange.result.next).toBe(true);
    }
    const third = fakeExchange(`10.0.0.3-${newId().slice(-6)}`, bearer);
    await limiter(third.request, third.response, third.next);
    expect(third.result.status).toBe(429);

    // And the raw token is never a key.
    const keys = await redis.keys('rl:tok:*');
    expect(keys.some((key) => key.includes('token-'))).toBe(false);
  });

  it('NFR-04: the limiter fails open when Redis is unavailable', async () => {
    const broken = { multi: () => { throw new Error('ECONNREFUSED'); } } as unknown as Redis;
    const onStoreError = vi.fn();
    const limiter = rateLimitMiddleware(broken, { perIpPerMinute: 1, perTokenPerMinute: 1, exempt: [], onStoreError });
    const exchange = fakeExchange('10.1.1.1');
    await limiter(exchange.request, exchange.response, exchange.next);
    expect(exchange.result.next).toBe(true);
    expect(onStoreError).toHaveBeenCalledOnce();
  });

  it('NFR-04: the running app sends rate-limit headers and exempts the health probe', async () => {
    const quotes = await authed('/price-book');
    expect(quotes.headers.get('ratelimit-limit')).toBe('100000');
    const health = await fetch(`${base}/health`);
    expect(health.headers.get('ratelimit-limit')).toBeNull();
  });

  // --- Zod on every route --------------------------------------------------

  it('NFR-04: every controller handler that takes a body or query parses it with Zod', () => {
    const root = join(__dirname, '..', 'src');
    const files: string[] = [];
    const walk = (dir: string) => {
      for (const entry of readdirSync(dir)) {
        const full = join(dir, entry);
        if (statSync(full).isDirectory()) walk(full);
        else if (entry.endsWith('.controller.ts')) files.push(full);
      }
    };
    walk(root);
    expect(files.length).toBeGreaterThan(15);

    const offenders: string[] = [];
    for (const file of files) {
      const source = readFileSync(file, 'utf8');
      // One segment per route handler: from a route decorator to the next.
      const segments = source.split(/(?=@(?:Get|Post|Put|Patch|Delete)\()/).slice(1);
      for (const segment of segments) {
        const handler = segment.match(/async\s+(\w+)\s*\(|\n\s+(\w+)\s*\(/);
        const name = handler?.[1] ?? handler?.[2] ?? '?';
        const takesInput = /@Body\(|@Query\(/.test(segment);
        if (takesInput && !/\.parse\(|\.safeParse\(/.test(segment)) {
          offenders.push(`${file.slice(root.length + 1)}#${name}`);
        }
      }
    }
    expect(offenders).toEqual([]);
  });

  it('NFR-04: no route returns a 5xx for hostile input, and none is polluted by __proto__', async () => {
    const modules = app.get(ModulesContainer);
    const routes: Array<{ method: string; path: string }> = [];
    const METHODS = ['GET', 'POST', 'PUT', 'DELETE', 'PATCH'];

    for (const module of modules.values()) {
      for (const wrapper of module.controllers.values()) {
        const controller = wrapper.metatype as (new (...args: never[]) => unknown) | null;
        if (!controller) continue;
        const prefix = [Reflect.getMetadata('path', controller) ?? ''].flat()[0] as string;
        for (const name of Object.getOwnPropertyNames(controller.prototype)) {
          const handler = (controller.prototype as Record<string, unknown>)[name];
          if (typeof handler !== 'function' || name === 'constructor') continue;
          const method = METHODS[Reflect.getMetadata('method', handler) as number];
          const path = Reflect.getMetadata('path', handler) as string | string[] | undefined;
          if (!method || path === undefined) continue;
          if (Reflect.getMetadata('medro:public', handler)) continue;
          for (const p of [path].flat()) {
            routes.push({ method, path: `/${[prefix, p].filter((x) => x && x !== '/').join('/')}` });
          }
        }
      }
    }
    expect(routes.length).toBeGreaterThan(100);

    const failures: string[] = [];
    const hostileBody = '{"__proto__":{"polluted":true},"constructor":{"prototype":{"polluted":true}},"q":{"$gt":""},"lines":"DROP TABLE lead"}';

    // Logging out would end the walk's own session; it is exercised elsewhere.
    for (const route of routes.filter((r) => !r.path.startsWith('/auth/logout'))) {
      const path = route.path.replace(/:(\w+)/g, (_m, name: string) =>
        name === 'id' || name.endsWith('Id') ? newId() : 'junk',
      );
      const query = '?limit=-1&from=not-a-date&to=%00&q=%27%3B--&types=lead,widget&cursor=%7B';
      const init: RequestInit = { method: route.method, signal: AbortSignal.timeout(10_000) };
      if (route.method !== 'GET' && route.method !== 'DELETE') {
        init.headers = { 'content-type': 'application/json' };
        init.body = hostileBody;
      }

      try {
        const response = await authed(`${path}${route.method === 'GET' ? query : ''}`, init);
        if (response.headers.get('content-type')?.includes('text/event-stream')) {
          await response.body?.cancel();
          continue;
        }
        await response.arrayBuffer();
        // Not 5xx is the invariant. A 2xx is allowed: schemas ignore unknown
        // keys by design, so a body of nothing but hostile extras is an empty
        // — and for some routes valid — request.
        if (response.status >= 500) failures.push(`${route.method} ${route.path} → ${response.status}`);
      } catch (error) {
        failures.push(`${route.method} ${route.path} → ${String(error)}`);
      }
    }

    expect(failures).toEqual([]);
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
  }, 300_000);
});
