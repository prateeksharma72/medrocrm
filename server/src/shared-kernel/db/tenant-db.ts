import { drizzle, type NodePgDatabase } from 'drizzle-orm/node-postgres';
import { sql } from 'drizzle-orm';
import type { Pool, PoolClient } from 'pg';
import { requireTenantContext, type TenantContext } from '../tenant/tenant-context.js';

/**
 * The only way application code reaches PostgreSQL (ADR-05, TAD 2.3).
 *
 * Two guarantees, and the reason this wrapper exists at all:
 *
 *  1. **No unscoped query.** Every entry point calls `requireTenantContext`
 *     first. Code that reaches the database outside `runInTenantContext` or
 *     `runAsSystem` throws before a statement is sent — it does not quietly
 *     read another tenant's rows.
 *
 *  2. **RLS actually applies.** Postgres row-level security here keys off
 *     `current_setting('app.tenant_id')`, which has to be set on the
 *     *connection*. With a pool, a connection is shared, so this issues
 *     `SET LOCAL` inside a transaction: the setting is scoped to that
 *     transaction and is gone when it ends, however it ends. A plain `SET`
 *     would leak one tenant's id onto the next request that borrowed the same
 *     connection, which is the exact bug RLS is meant to catch.
 *
 * Because `SET LOCAL` needs a transaction, reads run in one too. That is a
 * BEGIN/COMMIT round trip on a read, which is a real cost — and the right
 * trade for making a cross-tenant read impossible rather than merely unlikely.
 *
 * The application role must not be able to bypass RLS. `crm_app` is not a
 * superuser and does not own the tables, so it cannot; the migration also sets
 * FORCE ROW LEVEL SECURITY so a future ownership change does not silently
 * disable it.
 */
export type Db = NodePgDatabase<Record<string, never>>;

/** What a unit of work receives. Same Drizzle API, already tenant-scoped. */
export interface TenantTransaction {
  readonly db: Db;
  readonly context: TenantContext;
  /** Escape hatch for raw SQL that Drizzle cannot express (partitions, CTEs). */
  readonly client: PoolClient;
}

export class TenantDb {
  constructor(private readonly pool: Pool) {}

  /**
   * Runs `fn` in a transaction with `app.tenant_id` set for its duration.
   *
   * `operation` names the caller and appears in the error when there is no
   * tenant in scope, so the fix is obvious from the message alone.
   */
  async transaction<T>(
    operation: string,
    fn: (tx: TenantTransaction) => Promise<T>,
  ): Promise<T> {
    const context = requireTenantContext(operation);
    const client = await this.pool.connect();

    try {
      await client.query('BEGIN');
      // Parameterised: a tenant id is a UUID from a verified token, but this
      // is the one place a bad value would become a policy bypass.
      await client.query('SELECT set_config($1, $2, true)', [
        'app.tenant_id',
        context.tenantId,
      ]);

      const db = drizzle(client);
      const result = await fn({ db, context, client });

      await client.query('COMMIT');
      return result;
    } catch (error) {
      await client.query('ROLLBACK').catch(() => {
        // The connection is already broken; the pool will discard it. Keep the
        // original error — the rollback failure is a symptom, not the cause.
      });
      throw error;
    } finally {
      client.release();
    }
  }

  /**
   * A read. Identical machinery to `transaction` — the separate name is about
   * intent at the call site, and it marks every place that could be moved to
   * the read replica when reporting load justifies it (TAD 3.7).
   */
  async read<T>(
    operation: string,
    fn: (tx: TenantTransaction) => Promise<T>,
  ): Promise<T> {
    return this.transaction(operation, fn);
  }

  /**
   * For migrations, partition maintenance and the outbox relay's own polling
   * loop — work that is legitimately cross-tenant and must not carry an
   * `app.tenant_id`.
   *
   * Deliberately verbose to call. If you are reaching for this from a feature,
   * you are about to write a cross-tenant query; do not.
   */
  async unsafeCrossTenant<T>(
    justification: string,
    fn: (client: PoolClient) => Promise<T>,
  ): Promise<T> {
    if (!justification.trim()) {
      throw new Error('unsafeCrossTenant requires a written justification.');
    }
    const client = await this.pool.connect();
    try {
      return await fn(client);
    } finally {
      client.release();
    }
  }

  async healthy(): Promise<boolean> {
    try {
      await this.pool.query('SELECT 1');
      return true;
    } catch {
      return false;
    }
  }

  async close(): Promise<void> {
    await this.pool.end();
  }
}

/**
 * Convenience for `WHERE tenant_id = current_setting(...)` in raw SQL.
 *
 * `nullif(..., '')` for the same reason the RLS policies carry it: a custom GUC
 * that has been SET LOCAL once reverts to the empty string, not NULL, so a bare
 * cast raises `invalid input syntax for type uuid: ""` on a recycled pooled
 * connection. This yields NULL instead, and the comparison is simply false.
 */
export const currentTenantSql = sql`nullif(current_setting('app.tenant_id', true), '')::uuid`;
