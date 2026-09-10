import { Pool, type PoolConfig } from 'pg';

/**
 * Two roles, two pools (TAD 3.9).
 *
 *   crm_app     — the runtime role. No DDL. No UPDATE or DELETE on
 *                 audit_event (FR-14.1). Subject to RLS.
 *   crm_migrate — owns DDL, used only by the pre-deploy migration step and
 *                 never by a request or a job.
 *   crm_relay   — the outbox relay only. Carries BYPASSRLS because draining
 *                 the outbox is cross-tenant by nature, and is granted
 *                 privileges on `outbox` alone so that bypass reaches exactly
 *                 one table (ADR-03).
 *
 * They are separate pools rather than one pool with SET ROLE because a pooled
 * connection that changed role and then failed to change back is a privilege
 * escalation that would be very hard to notice.
 *
 * Statement timeouts differ by role (TAD 3.9): a web request that has not
 * finished in 15 s is a bug the user is waiting on, while a worker legitimately
 * runs a five-minute import chunk.
 */
export type DbRole = 'app' | 'migrate' | 'relay';

const WEB_STATEMENT_TIMEOUT_MS = 15_000;
const WORKER_STATEMENT_TIMEOUT_MS = 5 * 60_000;

export interface PoolOptions {
  readonly connectionString: string;
  readonly role: DbRole;
  /** Workers get the longer statement timeout. */
  readonly runtime?: 'web' | 'worker';
  readonly max?: number;
  readonly applicationName?: string;
}

export function createPool(options: PoolOptions): Pool {
  const isWorker = options.runtime === 'worker';

  const config: PoolConfig = {
    connectionString: options.connectionString,
    max: options.max ?? (options.role === 'migrate' ? 2 : isWorker ? 10 : 20),
    application_name:
      options.applicationName ?? `medro-crm-${options.runtime ?? options.role}`,
    // Migrations must never be cut off mid-DDL; a lock wait on a busy table is
    // slow but legitimate, and a half-applied migration is much worse.
    statement_timeout:
      options.role === 'migrate'
        ? 0
        : isWorker
          ? WORKER_STATEMENT_TIMEOUT_MS
          : WEB_STATEMENT_TIMEOUT_MS,
    idle_in_transaction_session_timeout: options.role === 'migrate' ? 0 : 30_000,
  };

  const pool = new Pool(config);

  // An idle-client error (server restart, failover) must not take the process
  // down; the pool discards the client and the next checkout reconnects.
  pool.on('error', (error) => {
    console.error(
      `[db:${options.role}] idle client error: ${error.message}`,
    );
  });

  return pool;
}

export interface DatabaseUrls {
  readonly app: string;
  readonly migrate: string;
  readonly relay: string;
}

export function readDatabaseUrls(env: NodeJS.ProcessEnv = process.env): DatabaseUrls {
  const app = env.DATABASE_URL;
  if (!app) throw new Error('DATABASE_URL is not set.');
  return {
    app,
    // Falls back to the app URL only so a fresh clone can run; CI and every
    // deployed environment sets all three, and the roles differ there.
    migrate: env.DATABASE_MIGRATE_URL ?? app,
    relay: env.DATABASE_RELAY_URL ?? app,
  };
}
