import { Global, Module } from '@nestjs/common';
import { APP_INTERCEPTOR } from '@nestjs/core';
import { Redis } from 'ioredis';
import type { Pool } from 'pg';
import { AuditWriter } from '../shared-kernel/audit/audit.writer.js';
import { createPool } from '../shared-kernel/db/pools.js';
import { TenantDb } from '../shared-kernel/db/tenant-db.js';
import { MIGRATE_POOL, REDIS, RELAY_DB } from '../shared-kernel/di/tokens.js';
import {
  TenantDirectory,
  TENANT_DIRECTORY,
} from '../shared-kernel/tenant/tenant-directory.js';
import { OutboxRelay } from '../shared-kernel/outbox/relay.worker.js';
import { TenantContextInterceptor } from '../shared-kernel/tenant/tenant-context.interceptor.js';
import { SubscriptionRegistry } from '../shared-kernel/outbox/subscription-registry.js';
import { readConfig, type AppConfig } from './config.js';
import { buildSubscriptionRegistry } from './subscriptions.js';

/**
 * The shared kernel's runtime, as a `@Global()` module.
 *
 * Global because every feature module needs `TenantDb`, Redis and the audit
 * writer, and the alternative — each module importing a kernel module — would
 * mean fourteen import lists that must not disagree, plus a real risk of two
 * modules ending up with two different connection pools.
 *
 * `@Global()` is used sparingly and deliberately: it is right for
 * infrastructure that is singular by definition and wrong for anything with
 * business meaning. Nothing here has any — that is what "shared kernel" means
 * (CLAUDE.md).
 *
 * Feature modules still declare what they inject; global only removes the
 * import bookkeeping, not the dependency.
 */
export const APP_CONFIG = Symbol('APP_CONFIG');
export const DB_POOL = Symbol('DB_POOL');
export const RELAY_POOL = Symbol('RELAY_POOL');

export { MIGRATE_POOL, REDIS, RELAY_DB, TENANT_DIRECTORY };

@Global()
@Module({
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
      // A separate pool on a separate role for the one component that is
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
          max: 4,
        }),
    },
    {
      // The DDL role, for partition maintenance only.
      //
      // `crm_app` holds no CREATE on the schema by design (TAD 3.9), so the
      // job that provisions next month's partitions cannot run as it. Small
      // pool: this is used by one job, once a day.
      provide: MIGRATE_POOL,
      inject: [APP_CONFIG],
      useFactory: (config: AppConfig): Pool =>
        createPool({
          connectionString: config.migrateUrl,
          role: 'migrate',
          runtime: 'worker',
          max: 2,
        }),
    },
    {
      // The tenants every scheduled sweep iterates.
      //
      // A job has no request and therefore no tenant scope, and outside a
      // scope RLS makes `crm_app` see zero rows — silently. So a sweep opens a
      // real scope per tenant instead of trying to read across them.
      provide: TENANT_DIRECTORY,
      useFactory: (): TenantDirectory =>
        new TenantDirectory([readConfig().defaultTenantId]),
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
    { provide: AuditWriter, useClass: AuditWriter },
    // Global, so every authenticated request runs inside a tenant scope and no
    // controller has to remember to open one (ADR-05). Runs after the guards,
    // which is why it is an interceptor and not middleware.
    { provide: APP_INTERCEPTOR, useClass: TenantContextInterceptor },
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
  exports: [
    APP_CONFIG,
    DB_POOL,
    RELAY_DB,
    REDIS,
    TENANT_DIRECTORY,
    MIGRATE_POOL,
    TenantDb,
    AuditWriter,
    SubscriptionRegistry,
    OutboxRelay,
  ],
})
export class KernelModule {}
