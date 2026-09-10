import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { createPool } from '../src/shared-kernel/db/pools.js';
import { TenantDb } from '../src/shared-kernel/db/tenant-db.js';
import { newId, type Uuid } from '../src/shared-kernel/ids/uuidv7.js';
import { runInTenantContext } from '../src/shared-kernel/tenant/tenant-context.js';
import { Client } from 'pg';

/**
 * FR-10.2 — idempotency on inbound events, enforced by the database.
 *
 * "Replaying the same MedroWorks trial event 5 times creates one lead and one
 * event" is an acceptance criterion about a *constraint*, not about a code
 * path. Application-level "check then insert" loses this race under concurrent
 * webhook delivery, which is exactly when a provider retries. So the guarantee
 * lives in `uq_inbound_external (tenant_id, provider, external_id)` and this
 * suite proves the constraint is really there and really refuses.
 *
 * This is also the regression test for the partitioning decision: the table was
 * briefly partitioned by received_at, which forced the timestamp into the
 * unique key and would have let a replay a month later through. The final
 * assertion below — same external_id, different received_at, still rejected —
 * fails on that design and passes on this one.
 */
describe.runIf(inject('containersAvailable'))(
  'FR-10.2: inbound event idempotency',
  () => {
    let pool: Pool;
    let db: TenantDb;
    const tenantId = newId();

    beforeAll(async () => {
      pool = createPool({
        connectionString: inject('databaseUrl'),
        role: 'app',
        runtime: 'worker',
      });
      db = new TenantDb(pool);

      const admin = new Client({ connectionString: inject('superuserUrl') });
      await admin.connect();
      await admin.query(`INSERT INTO tenant (id, name) VALUES ($1, 'Inbound Co')`, [
        tenantId,
      ]);
      await admin.end();
    });

    afterAll(async () => {
      await pool.end();
    });

    it('FR-10.2: accepts the first delivery of a webhook', async () => {
      await expect(land('medroworks', 'trial-created-9001')).resolves.toBe(1);
    });

    it('FR-10.2: rejects a replay carrying the same external id', async () => {
      await land('medroworks', 'trial-created-9002');

      await expect(land('medroworks', 'trial-created-9002')).rejects.toThrow(
        /uq_inbound_external|duplicate key/i,
      );

      expect(await countOf('medroworks', 'trial-created-9002')).toBe(1);
    });

    it('FR-10.2: five replays of one trial event leave exactly one row', async () => {
      const externalId = 'trial-created-9003';
      let accepted = 0;

      for (let attempt = 0; attempt < 5; attempt += 1) {
        try {
          await land('medroworks', externalId);
          accepted += 1;
        } catch {
          // A refused replay is the success case, not an error to surface.
        }
      }

      expect(accepted).toBe(1);
      expect(await countOf('medroworks', externalId)).toBe(1);
    });

    it('FR-10.2: the same external id from a different provider is not a duplicate', async () => {
      // Providers mint ids independently, so the key is scoped by provider.
      // Collapsing them would silently drop a real event.
      await land('medroworks', 'shared-id-1');
      await expect(land('apollo', 'shared-id-1')).resolves.toBe(1);
    });

    it('FR-10.2: a replay is refused even when it arrives a month later', async () => {
      const externalId = 'trial-created-9004';
      await land('medroworks', externalId);

      // The regression assertion. With received_at in the unique key — which is
      // what partitioning by received_at would have required — this insert
      // succeeds and the same trial creates a second lead.
      await expect(
        land('medroworks', externalId, "now() + interval '35 days'"),
      ).rejects.toThrow(/uq_inbound_external|duplicate key/i);

      expect(await countOf('medroworks', externalId)).toBe(1);
    });

    it('is not partitioned, so the unique key can be the exact Appendix A key', async () => {
      const result = await inTenant(async () =>
        db.read('inbound.relkind', async ({ client }) =>
          client.query<{ relkind: string }>(
            `SELECT relkind FROM pg_class WHERE relname = 'integration_inbound_event'`,
          ),
        ),
      );
      // 'p' would be a partitioned table; 'r' is an ordinary one.
      expect(result.rows[0]?.relkind).toBe('r');
    });

    // --- helpers ------------------------------------------------------------

    /** One webhook landing in the inbox. Returns the number of rows written. */
    async function land(
      provider: string,
      externalId: string,
      receivedAtSql = 'now()',
    ): Promise<number> {
      return inTenant(async () =>
        db.transaction('inbound.land', async ({ client }) => {
          const result = await client.query(
            `INSERT INTO integration_inbound_event
               (id, tenant_id, provider, external_id, signature_ok, payload, received_at)
             VALUES ($1, $2, $3, $4, true, $5, ${receivedAtSql})`,
            [newId(), tenantId, provider, externalId, { kind: 'trial_created' }],
          );
          return result.rowCount ?? 0;
        }),
      );
    }

    async function countOf(provider: string, externalId: string): Promise<number> {
      const result = await inTenant(async () =>
        db.read('inbound.count', async ({ client }) =>
          client.query<{ count: string }>(
            `SELECT count(*)::text AS count FROM integration_inbound_event
              WHERE provider = $1 AND external_id = $2`,
            [provider, externalId],
          ),
        ),
      );
      return Number(result.rows[0]!.count);
    }

    function inTenant<T>(fn: () => Promise<T>): Promise<T> {
      return runInTenantContext(
        {
          tenantId: tenantId as Uuid,
          userId: newId(),
          correlationId: newId(),
          source: 'test',
        },
        fn,
      );
    }
  },
);
