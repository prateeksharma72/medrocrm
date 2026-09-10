import { Client, Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { MissingTenantContextError } from '../src/shared-kernel/errors/problem.js';
import { newId, type Uuid } from '../src/shared-kernel/ids/uuidv7.js';
import { TenantDb } from '../src/shared-kernel/db/tenant-db.js';
import { runInTenantContext } from '../src/shared-kernel/tenant/tenant-context.js';
import { createPool } from '../src/shared-kernel/db/pools.js';

/**
 * The two tenancy guarantees, proved against a real database (ADR-05).
 *
 * One is an application guarantee (the wrapper refuses to run unscoped) and one
 * is a database guarantee (RLS refuses to return another tenant's rows even if
 * the application guarantee were bypassed). They are tested separately because
 * they fail separately, and the second is what saves us when the first has a
 * hole in it.
 */
describe.runIf(inject('containersAvailable'))('tenant isolation', () => {
  let pool: Pool;
  let db: TenantDb;
  const tenantA = newId();
  const tenantB = newId();

  beforeAll(async () => {
    pool = createPool({
      connectionString: inject('databaseUrl'),
      role: 'app',
      runtime: 'web',
    });
    db = new TenantDb(pool);

    // Seed two tenants as the migrate role — the app role is RLS-bound and
    // could not create a tenant it cannot yet see.
    const admin = new Client({ connectionString: inject('superuserUrl') });
    await admin.connect();
    await admin.query(
      `INSERT INTO tenant (id, name) VALUES ($1, 'Tenant A'), ($2, 'Tenant B')`,
      [tenantA, tenantB],
    );
    await admin.end();
  });

  afterAll(async () => {
    await pool.end();
  });

  it('refuses any query with no tenant in scope', async () => {
    // No runInTenantContext around this call. The wrapper must throw before a
    // statement reaches the database.
    await expect(
      db.read('lead.list', async ({ db: scoped }) =>
        scoped.execute('SELECT 1'),
      ),
    ).rejects.toThrow(MissingTenantContextError);
  });

  it('names the operation in the error, so the fix is obvious', async () => {
    await expect(
      db.transaction('opportunity.updateStage', async () => undefined),
    ).rejects.toThrow(/opportunity\.updateStage/);
  });

  it('RLS blocks a cross-tenant read even when the id is known', async () => {
    const roleId = newId();
    const userId = newId();

    // Tenant A creates a user.
    await inTenant(tenantA, async () => {
      await db.transaction('seed.a', async ({ client }) => {
        await client.query(
          `INSERT INTO role (id, tenant_id, key, name) VALUES ($1, $2, 'sales_rep', 'Sales Rep')`,
          [roleId, tenantA],
        );
        await client.query(
          `INSERT INTO app_user (id, tenant_id, email, full_name, role_id)
           VALUES ($1, $2, 'rep@tenant-a.test', 'A Rep', $3)`,
          [userId, tenantA, roleId],
        );
      });
    });

    // Tenant A sees it.
    const own = await inTenant(tenantA, async () =>
      db.read('user.byId', async ({ client }) =>
        client.query('SELECT id FROM app_user WHERE id = $1', [userId]),
      ),
    );
    expect(own.rowCount).toBe(1);

    // Tenant B asks for it by primary key — the strongest form of the attack,
    // since there is no filter to forget. RLS still returns nothing.
    const other = await inTenant(tenantB, async () =>
      db.read('user.byId', async ({ client }) =>
        client.query('SELECT id FROM app_user WHERE id = $1', [userId]),
      ),
    );
    expect(other.rowCount).toBe(0);

    // And an unfiltered scan from B leaks nothing either.
    const scan = await inTenant(tenantB, async () =>
      db.read('user.list', async ({ client }) =>
        client.query('SELECT id FROM app_user'),
      ),
    );
    expect(scan.rowCount).toBe(0);
  });

  it('ADR-05: FORCE RLS binds the table owner too, not just the app role', async () => {
    // Without FORCE, a table's owner bypasses every policy. crm_migrate owns
    // every table here — it ran the DDL — so if FORCE were missing, this
    // connection would read both tenants' users and the policy would be
    // decoration. Any future change that ran the app as the owner would then
    // silently disable tenancy, and nothing would fail.
    //
    // crm_migrate is deliberately not granted BYPASSRLS, which is what makes
    // this assertion meaningful.
    const owner = new Client({ connectionString: inject('migrateUrl') });
    await owner.connect();
    try {
      const asOwner = await owner.query('SELECT id FROM app_user');
      // No app.tenant_id is set on this connection, so the policy matches
      // nothing — for the owner exactly as for anyone else.
      expect(asOwner.rowCount).toBe(0);

      const forced = await owner.query<{ relrowsecurity: boolean; relforcerowsecurity: boolean }>(
        `SELECT relrowsecurity, relforcerowsecurity
           FROM pg_class WHERE relname = 'app_user'`,
      );
      expect(forced.rows[0]?.relrowsecurity).toBe(true);
      expect(forced.rows[0]?.relforcerowsecurity).toBe(true);
    } finally {
      await owner.end();
    }
  });

  it('RLS refuses a write that claims another tenant', async () => {
    // WITH CHECK on the policy: tenant B cannot forge a row belonging to A.
    await expect(
      inTenant(tenantB, async () =>
        db.transaction('user.forge', async ({ client }) => {
          const roleId = newId();
          await client.query(
            `INSERT INTO role (id, tenant_id, key, name) VALUES ($1, $2, 'x', 'X')`,
            [roleId, tenantA],
          );
        }),
      ),
    ).rejects.toThrow(/row-level security/i);
  });

  it('does not leak app.tenant_id onto the next user of a pooled connection', async () => {
    // SET LOCAL is scoped to the transaction; a plain SET would survive here
    // and hand tenant A's scope to whoever borrowed the connection next.
    await inTenant(tenantA, async () =>
      db.read('probe', async ({ client }) => client.query('SELECT 1')),
    );

    const leaked = await pool.query(
      `SELECT current_setting('app.tenant_id', true) AS value`,
    );
    expect(leaked.rows[0]?.value ?? null).toBeFalsy();
  });

  it('FR-14.1: the app role cannot update or delete an audit row', async () => {
    const auditId = newId();

    await inTenant(tenantA, async () =>
      db.transaction('audit.write', async ({ client }) => {
        await client.query(
          `INSERT INTO audit_event (id, tenant_id, action, object_type, object_id)
           VALUES ($1, $2, 'update', 'lead', $3)`,
          [auditId, tenantA, newId()],
        );
      }),
    );

    await expect(
      inTenant(tenantA, async () =>
        db.transaction('audit.tamper', async ({ client }) => {
          await client.query(
            `UPDATE audit_event SET action = 'nothing-to-see' WHERE id = $1`,
            [auditId],
          );
        }),
      ),
    ).rejects.toThrow(/permission denied/i);

    await expect(
      inTenant(tenantA, async () =>
        db.transaction('audit.erase', async ({ client }) => {
          await client.query('DELETE FROM audit_event WHERE id = $1', [auditId]);
        }),
      ),
    ).rejects.toThrow(/permission denied/i);
  });

  function inTenant<T>(tenantId: Uuid, fn: () => Promise<T>): Promise<T> {
    return runInTenantContext(
      { tenantId, userId: newId(), correlationId: newId(), source: 'test' },
      fn,
    );
  }
});
