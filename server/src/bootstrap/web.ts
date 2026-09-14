import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import helmet from 'helmet';
import type { Redis } from 'ioredis';
import { REDIS } from '../shared-kernel/di/tokens.js';
import { ProblemDetailsFilter } from '../shared-kernel/errors/problem-details.filter.js';
import { rateLimitMiddleware } from '../shared-kernel/http/rate-limit.js';
import { requestIdMiddleware } from '../shared-kernel/http/request-context.js';
import { accessLogMiddleware, RequestAwareLogger } from '../shared-kernel/http/request-logger.js';
import { UuidParamPipe } from '../shared-kernel/http/uuid-param.pipe.js';
import { AppModule } from './app.module.js';
import type { AppConfig } from './config.js';
import { readSecurityConfig, type SecurityConfig } from './security-config.js';

/**
 * The HTTP tier (`MEDRO_ROLE=web`).
 *
 * Everything is served under `/api/v1` — including the health probe, so there
 * is exactly one base path to configure in the load balancer and nothing
 * answering outside the versioned surface (TAD 2.9). Breaking changes get
 * `/v2`; they never get a second unversioned route.
 *
 * The middleware order is the security model (NFR-04), so it is spelled out:
 *
 *   1. request id      — first, so every later line and error carries it
 *   2. access log      — one line per request, even a rejected one
 *   3. helmet          — headers on every response, including errors and 429s
 *   4. CORS allowlist  — before the limiter, so a 429 is still readable
 *   5. rate limit      — before authentication, so a flood of bad tokens costs
 *                        a Redis INCR and not a signature check and a session read
 *   6. guards, pipes, handlers, the problem-details filter
 *
 * Exported separately from `main.ts` so tests can boot the real application
 * — real filter, real middleware chain — without starting a listener.
 */
export const API_PREFIX = 'api/v1';

export async function createWebApp(
  overrides: { security?: SecurityConfig } = {},
): Promise<NestExpressApplication> {
  const security = overrides.security ?? readSecurityConfig();
  const logger = new RequestAwareLogger({ json: security.production });

  const app = await NestFactory.create<NestExpressApplication>(AppModule, { logger });

  // Behind the ALB the socket address is the balancer's; without this every
  // client shares one per-IP bucket.
  app.set('trust proxy', security.trustProxy);
  app.disable('x-powered-by');

  app.use(requestIdMiddleware);
  app.use(accessLogMiddleware(logger));
  app.use(
    helmet({
      // A JSON API renders nothing, so the policy allows nothing: if a response
      // is ever sniffed as HTML, it can load no script, frame nothing and be
      // framed by no one.
      contentSecurityPolicy: {
        useDefaults: false,
        directives: {
          defaultSrc: ["'none'"],
          frameAncestors: ["'none'"],
          baseUri: ["'none'"],
          formAction: ["'none'"],
        },
      },
      crossOriginResourcePolicy: { policy: 'same-site' },
      referrerPolicy: { policy: 'no-referrer' },
      strictTransportSecurity: { maxAge: 31_536_000, includeSubDomains: true },
    }),
  );

  const allowed = new Set(security.corsOrigins);
  app.enableCors({
    // A function, not the array, so a disallowed origin gets no CORS headers at
    // all rather than an error the browser reports as a network failure.
    origin: (origin, callback) => callback(null, origin === undefined || allowed.has(origin)),
    credentials: true,
    methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'],
    allowedHeaders: ['authorization', 'content-type', 'idempotency-key', 'x-request-id', 'x-correlation-id'],
    exposedHeaders: ['x-request-id', 'retry-after', 'ratelimit-limit', 'ratelimit-remaining', 'ratelimit-reset'],
    maxAge: 600,
  });

  app.use(
    rateLimitMiddleware(app.get<Redis>(REDIS), {
      perIpPerMinute: security.rateLimitPerIpPerMinute,
      perTokenPerMinute: security.rateLimitPerTokenPerMinute,
      exempt: [`/${API_PREFIX}/health`],
      onStoreError: (error) =>
        logger.warn({ msg: 'rate limiter store unavailable; failing open', error: String(error) }, 'http'),
    }),
  );

  app.setGlobalPrefix(API_PREFIX);
  // One error shape for the whole surface, RFC 9457 (TAD 2.9). Registered here
  // rather than as an APP_FILTER provider so it is impossible for a module to
  // be loaded without it.
  app.useGlobalFilters(new ProblemDetailsFilter());
  app.useGlobalPipes(new UuidParamPipe());
  // SIGTERM from ECS drains in-flight requests and closes the pool through
  // AppModule.onApplicationShutdown, which is what makes blue-green cutover
  // lose no work.
  app.enableShutdownHooks();

  return app;
}

export async function startWeb(config: AppConfig): Promise<NestExpressApplication> {
  const app = await createWebApp();
  await app.listen(config.port);
  console.log(
    `[web] listening on :${config.port}${`/${API_PREFIX}`} (${config.nodeEnv})`,
  );
  return app;
}
