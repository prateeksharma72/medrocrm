import {
  Inject,
  Module,
  type MiddlewareConsumer,
  type NestModule,
  type OnApplicationShutdown,
} from '@nestjs/common';
import { Redis } from 'ioredis';
import type { Pool } from 'pg';
import { createPool } from '../shared-kernel/db/pools.js';
import { TenantDb } from '../shared-kernel/db/tenant-db.js';
import { OutboxRelay } from '../shared-kernel/outbox/relay.worker.js';
import { SubscriptionRegistry } from '../shared-kernel/outbox/subscription-registry.js';
import { TenantContextMiddleware } from '../shared-kernel/tenant/tenant.middleware.js';
import { readConfig, type AppConfig } from './config.js';
import { HealthController } from './health.controller.js';
import { buildSubscriptionRegistry } from './subscriptions.js';

/**
 * The composition root (TAD 2.12, ADR-01).
 *
 * This is the only place allowed to import every module's public barrel, and
 * the only place that knows the shape of the whole system. Feature modules
 * never reach across to wire themselves — that is what makes the boundary in
 * `eslint.config.js` enforceable rather than aspirational.
 *
 * Both roles load this module. `MEDRO_ROLE` decides what runs on top of it:
 * the HTTP listener (`web.ts`) or the queue consumers and relay (`worker.ts`).
 * The shared half — the pool, the tenant-scoped database, Redis, the
 * subscription registry — is identical in both, which is the point of one
 * deployable.
 *
 * Feature modules are registered in `imports` as they are built. Today there
 * are none: the skeleton has public barrels with no behaviour behind them, and
 * inventing behaviour no FR asks for is how a scaffold becomes a liability.
 */
export const APP_CONFIG = Symbol('APP_CONFIG');
export const DB_POOL = Symbol('DB_POOL');
export const RELAY_POOL = Symbol('RELAY_POOL');
export const RELAY_DB = Symbol('RELAY_DB');
export const REDIS = Symbol('REDIS');

@Module({
  controllers: [HealthController],
  providers: [
    {
      provide: APP_CONFIG,
      useFactory: (): AppConfig => readConfig(),
    },
    {
      provide: DB_POOL,
      inject: [APP_CONFIG],
      useFactory: (config: AppConfig): Pool =>
        createPool({
          connectionString: config.databaseUrl,
          role: 'app',
          runtime: config.role,
        }),
    },
    {
      // A separate pool, on a separate role, for the one component that is
      // legitimately cross-tenant. Keeping it separate is what lets crm_app
      // stay fully RLS-bound (ADR-05) while the relay still sees every
      // tenant's pending events.
      provide: RELAY_POOL,
      inject: [APP_CONFIG],
      useFactory: (config: AppConfig): Pool =>
        createPool({
          connectionString: config.relayUrl,
          role: 'relay',
          runtime: 'worker',
          // The relay is one polling loop, not a request tier.
          max: 4,
        }),
    },
    {
      provide: RELAY_DB,
      inject: [RELAY_POOL],
      useFactory: (pool: Pool): TenantDb => new TenantDb(pool),
    },
    {
      provide: REDIS,
      inject: [APP_CONFIG],
      useFactory: (config: AppConfig): Redis =>
        // BullMQ requires this to be null rather than a number: a blocking
        // command that gave up after N retries would drop a worker off its
        // queue silently, which looks exactly like "no work to do".
        new Redis(config.redisUrl, { maxRetriesPerRequest: null }),
    },
    {
      provide: TenantDb,
      inject: [DB_POOL],
      useFactory: (pool: Pool): TenantDb => new TenantDb(pool),
    },
    {
      provide: SubscriptionRegistry,
      useFactory: (): SubscriptionRegistry => buildSubscriptionRegistry(),
    },
    {
      provide: OutboxRelay,
      inject: [RELAY_DB, SubscriptionRegistry, REDIS],
      useFactory: (
        db: TenantDb,
        registry: SubscriptionRegistry,
        redis: Redis,
      ): OutboxRelay => new OutboxRelay(db, registry, redis),
    },
  ],
  exports: [APP_CONFIG, TenantDb, SubscriptionRegistry, OutboxRelay, REDIS],
})
export class AppModule implements NestModule, OnApplicationShutdown {
  // Both tokens named explicitly: esbuild (which `tsx` uses in development)
  // does not emit `design:paramtypes`, so a type-only dependency resolves to
  // undefined there and the app boots only when built with tsc.
  constructor(
    @Inject(TenantDb) private readonly db: TenantDb,
    @Inject(RELAY_DB) private readonly relayDb: TenantDb,
  ) {}

  configure(consumer: MiddlewareConsumer): void {
    consumer
      .apply(TenantContextMiddleware)
      // The health probe has no token and belongs to no tenant. Everything
      // else opens a tenant scope before it reaches a controller, so no
      // request path can reach the database unscoped (ADR-05).
      .exclude('health')
      // `{*path}`, not `*`. Nest 11 uses path-to-regexp v8, where a bare `*`
      // is no longer a valid wildcard; it is auto-converted with a warning
      // today and will simply stop matching later, which would silently drop
      // the tenant scope from every request.
      .forRoutes('{*path}');
  }

  async onApplicationShutdown(): Promise<void> {
    await Promise.all([this.db.close(), this.relayDb.close()]);
  }
}
