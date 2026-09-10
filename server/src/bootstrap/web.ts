import { NestFactory } from '@nestjs/core';
import type { INestApplication } from '@nestjs/common';
import { ProblemDetailsFilter } from '../shared-kernel/errors/problem-details.filter.js';
import { AppModule } from './app.module.js';
import type { AppConfig } from './config.js';

/**
 * The HTTP tier (`MEDRO_ROLE=web`).
 *
 * Everything is served under `/api/v1` — including the health probe, so there
 * is exactly one base path to configure in the load balancer and nothing
 * answering outside the versioned surface (TAD 2.9). Breaking changes get
 * `/v2`; they never get a second unversioned route.
 *
 * Exported separately from `main.ts` so tests can boot the real application
 * — real filter, real middleware chain — without starting a listener.
 */
export const API_PREFIX = 'api/v1';

export async function createWebApp(): Promise<INestApplication> {
  const app = await NestFactory.create(AppModule, { bufferLogs: false });

  app.setGlobalPrefix(API_PREFIX);
  // One error shape for the whole surface, RFC 9457 (TAD 2.9). Registered here
  // rather than as an APP_FILTER provider so it is impossible for a module to
  // be loaded without it.
  app.useGlobalFilters(new ProblemDetailsFilter());
  // SIGTERM from ECS drains in-flight requests and closes the pool through
  // AppModule.onApplicationShutdown, which is what makes blue-green cutover
  // lose no work.
  app.enableShutdownHooks();

  return app;
}

export async function startWeb(config: AppConfig): Promise<INestApplication> {
  const app = await createWebApp();
  await app.listen(config.port);
  console.log(
    `[web] listening on :${config.port}${`/${API_PREFIX}`} (${config.nodeEnv})`,
  );
  return app;
}
