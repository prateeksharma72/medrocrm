import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { inject } from 'vitest';
import { createPool } from '../src/shared-kernel/db/pools.js';
import { TenantDb } from '../src/shared-kernel/db/tenant-db.js';
import { newId, type Uuid } from '../src/shared-kernel/ids/uuidv7.js';
import type { SecurityPrincipal } from '../src/shared-kernel/security/principal.js';
import { AccessService } from '../src/modules/identity/internal/service/access.service.js';
import { SearchService, toPrefixQuery } from '../src/modules/search/internal/service/search.service.js';
import { searchQuerySchema } from '../src/modules/search/internal/http/search.controller.js';
import { asSuperuser, asUser, ROLE, seedTeam, seedUser } from './support/identity-fixture.js';
import { PIPELINE, SEEDED_TENANT, STAGE } from './support/account-fixture.js';
import { removeTenant, seedSecondTenant } from './support/second-tenant.js';

/**
 * FR-12.1 — global search across leads, contacts, accounts, opportunities and
 * notes, with typeahead, under the reader's ACL, under 500 ms.
 *
 * Every searched word carries a random suffix, so the primary tenant's other
 * fixtures never match and counts are exact.
 */
const INBOUND_WEBSITE = '01900000-0011-7000-8000-000000000004';

describe('search: global, grouped, ACL-filtered', () => {
  let pool: ReturnType<typeof createPool>;
  let search: SearchService;
  let access: AccessService;
  let manager: Uuid;
  let repA: Uuid;
  let repB: Uuid;
  let managerP: SecurityPrincipal;
  let repAP: SecurityPrincipal;

  const s = newId().slice(-6).replace(/-/g, '');
  const word = `quorvex${s}`;
  const ids = {
    leadA: newId(),
    leadB: newId(),
    accountA: newId(),
    accountB: newId(),
    contact: newId(),
    deal: newId(),
    noteA: newId(),
    noteB: newId(),
  };

  beforeAll(async () => {
    pool = createPool({ connectionString: inject('databaseUrl'), role: 'app', runtime: 'web' });
    const db = new TenantDb(pool);
    access = new AccessService(db);
    search = new SearchService(db, access);

    const teamA = await seedTeam(`search-a-${s}`);
    const teamB = await seedTeam(`search-b-${s}`);
    manager = await seedUser({ email: `search.m.${s}@medro.test`, roleId: ROLE.salesManager });
    repA = await seedUser({ email: `search.a.${s}@medro.test`, roleId: ROLE.salesRep, teamId: teamA });
    repB = await seedUser({ email: `search.b.${s}@medro.test`, roleId: ROLE.salesRep, teamId: teamB });
    managerP = (await asUser(manager, () => access.loadPrincipal(manager, newId())))!;
    repAP = (await asUser(repA, () => access.loadPrincipal(repA, newId())))!;

    await asSuperuser(async (client) => {
      const lead = (id: string, owner: string, team: string, company: string) =>
        client.query(
          `INSERT INTO lead (id, tenant_id, owner_id, owner_team_id, company, source_id,
                             business_line, status, created_at, updated_at)
           VALUES ($1, $2, $3, $4, $5, $6, 'services', 'new', now(), now())`,
          [id, SEEDED_TENANT, owner, team, company, INBOUND_WEBSITE],
        );
      await lead(ids.leadA, repA, teamA, `${word} Industries`);
      await lead(ids.leadB, repB, teamB, `${word} Beta`);

      const account = (id: string, owner: string, team: string, name: string) =>
        client.query(
          `INSERT INTO account (id, tenant_id, owner_id, owner_team_id, name, type, industry, created_at, updated_at)
           VALUES ($1, $2, $3, $4, $5, 'customer', 'logistics', now(), now())`,
          [id, SEEDED_TENANT, owner, team, name],
        );
      await account(ids.accountA, repA, teamA, `Halvorsen${s} Freight`);
      await account(ids.accountB, repB, teamB, `Brightwater${s} Holdings`);

      await client.query(
        `INSERT INTO contact (id, tenant_id, account_id, owner_id, owner_team_id, first_name, last_name,
                              title, consent_email, consent_whatsapp, consent_call, custom_fields,
                              created_at, updated_at)
         VALUES ($1, $2, $3, $4, $5, 'Imara', $6, 'CTO', false, false, false, '{}', now(), now())`,
        [ids.contact, SEEDED_TENANT, ids.accountA, repA, teamA, word],
      );
      await client.query(
        `INSERT INTO contact_email (contact_id, tenant_id, email, is_primary) VALUES ($1, $2, $3, true)`,
        [ids.contact, SEEDED_TENANT, `imara.${s}@halvorsen.test`],
      );

      await client.query(
        `INSERT INTO opportunity
           (id, tenant_id, owner_id, owner_team_id, account_id, pipeline_id, stage_id, name,
            amount, currency, amount_base, probability, forecast_category, business_line,
            status, qualification, custom_fields, stage_entered_at, created_at, updated_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 100000, 'INR', 100000, 10, 'pipeline',
                 'services', 'open', '{}', '{}', now(), now(), now())`,
        [ids.deal, SEEDED_TENANT, repA, teamA, ids.accountA, PIPELINE.services, STAGE.servicesDiscovery, `${word} platform build`],
      );

      const note = async (id: string, leadId: string, owner: string, body: string) => {
        const activityId = newId();
        // One timestamp for both: the note's foreign key is (activity_id,
        // activity_at), because `activity` is partitioned on occurred_at.
        const at = new Date();
        await client.query(
          `INSERT INTO activity (id, tenant_id, type, related_type, related_id, subject, is_system,
                                 user_id, metadata, occurred_at, created_at, updated_at)
           VALUES ($1, $2, 'note', 'lead', $3, 'Note', false, $4, '{}', $5, now(), now())`,
          [activityId, SEEDED_TENANT, leadId, owner, at],
        );
        await client.query(
          `INSERT INTO note (id, tenant_id, activity_id, activity_at, related_type, related_id,
                             body_html, pinned, created_at, updated_at)
           VALUES ($1, $2, $3, $4, 'lead', $5, $6, false, now(), now())`,
          [id, SEEDED_TENANT, activityId, at, leadId, body],
        );
      };
      await note(ids.noteA, ids.leadA, repA, `<p>Pricing for <strong>${word}</strong> agreed</p>`);
      await note(ids.noteB, ids.leadB, repB, `<p>${word} wants a discount</p>`);

      // Rep B's account, shared with rep A (FR-03.4).
      await client.query(
        `INSERT INTO account_share (id, tenant_id, account_id, user_id, access, created_at, created_by)
         VALUES ($1, $2, $3, $4, 'read', now(), $5)`,
        [newId(), SEEDED_TENANT, ids.accountB, repA, repB],
      );
    });
  }, 120_000);

  afterAll(async () => {
    await asSuperuser(async (client) => {
      await client.query(`DELETE FROM note WHERE id = ANY($1::uuid[])`, [[ids.noteA, ids.noteB]]);
      await client.query(`DELETE FROM opportunity WHERE id = $1`, [ids.deal]);
      await client.query(`DELETE FROM contact_email WHERE contact_id = $1`, [ids.contact]);
      await client.query(`DELETE FROM contact WHERE id = $1`, [ids.contact]);
      await client.query(`DELETE FROM account_share WHERE account_id = $1`, [ids.accountB]);
      await client.query(`DELETE FROM lead WHERE id = ANY($1::uuid[])`, [[ids.leadA, ids.leadB]]);
    });
    await pool.end();
  });

  const idsOf = (hits: Array<{ id: string }> | undefined) => (hits ?? []).map((h) => h.id).sort();

  it('FR-12.1: one query returns grouped results across every object', async () => {
    const result = await asUser(manager, () => search.search(managerP, word, { limit: 10 }));

    expect(idsOf(result.lead)).toEqual([ids.leadA, ids.leadB].sort());
    expect(idsOf(result.contact)).toEqual([ids.contact]);
    expect(idsOf(result.opportunity)).toEqual([ids.deal]);
    expect(idsOf(result.note)).toEqual([ids.noteA, ids.noteB].sort());
    expect(result.contact![0]).toMatchObject({ title: `Imara ${word}`, subtitle: `CTO · Halvorsen${s} Freight` });
  });

  it('FR-12.1: typeahead matches on a prefix', async () => {
    const result = await asUser(manager, () =>
      search.search(managerP, word.slice(0, word.length - 2), { types: ['opportunity'] }),
    );
    expect(idsOf(result.opportunity)).toEqual([ids.deal]);
    expect(result.lead).toBeUndefined();
  });

  it('FR-12.1: a misspelt account name still matches', async () => {
    const result = await asUser(manager, () =>
      search.search(managerP, `Halvorsen${s} Frieght`, { types: ['account'] }),
    );
    expect(idsOf(result.account)).toContain(ids.accountA);
  });

  it('FR-12.1: an email finds its contact exactly', async () => {
    const result = await asUser(manager, () =>
      search.search(managerP, `IMARA.${s}@halvorsen.test`, { types: ['contact'] }),
    );
    expect(idsOf(result.contact)).toEqual([ids.contact]);
  });

  it("FR-12.1: a rep never sees another team's records, or notes on them", async () => {
    const result = await asUser(repA, () => search.search(repAP, word, { limit: 10 }));

    expect(idsOf(result.lead)).toEqual([ids.leadA]);
    expect(idsOf(result.note)).toEqual([ids.noteA]);
  });

  it('FR-12.1: an account shared with the rep is searchable by them', async () => {
    const result = await asUser(repA, () =>
      search.search(repAP, `Brightwater${s}`, { types: ['account'] }),
    );
    expect(idsOf(result.account)).toEqual([ids.accountB]);
  });

  it('FR-12.1: tsquery syntax in the input cannot break the query', async () => {
    expect(toPrefixQuery(`a:* | !(b <-> 'c`)).toBe('a:* & b:* & c:*');
    expect(toPrefixQuery('!!! ***')).toBeNull();
    await expect(
      asUser(manager, () => search.search(managerP, `${word} | !( <->`)),
    ).resolves.toBeDefined();
    expect(searchQuerySchema.safeParse({ q: 'a' }).success).toBe(false);
    expect(searchQuerySchema.safeParse({ q: 'ab', types: 'lead,widget' }).success).toBe(false);
  });
});

describe.runIf(inject('containersAvailable'))('search: performance at 50k leads', () => {
  let pool: ReturnType<typeof createPool>;
  let search: SearchService;
  let manager: Uuid;
  let principal: SecurityPrincipal;
  // SEARCH_PERF_ROWS lets the same test be run once at a larger size (PROGRESS.md records 300k).
  const ROWS = Number(process.env.SEARCH_PERF_ROWS ?? 50_000);
  const WORDS = ['alder', 'birch', 'cedar', 'delta', 'ember', 'fjord', 'grove', 'haven', 'iris', 'juniper'];

  beforeAll(async () => {
    pool = createPool({ connectionString: inject('databaseUrl'), role: 'app', runtime: 'web' });
    const db = new TenantDb(pool);
    const access = new AccessService(db);
    search = new SearchService(db, access);
    manager = await seedUser({ email: `search.perf.${newId().slice(-8)}@medro.test`, roleId: ROLE.salesManager });
    principal = (await asUser(manager, () => access.loadPrincipal(manager, newId())))!;

    await asSuperuser(async (client) => {
      await client.query(
        `INSERT INTO lead (id, tenant_id, owner_id, first_name, last_name, company, source_id,
                           business_line, status, created_at, updated_at)
         SELECT gen_random_uuid(), $1::uuid, $2::uuid,
                'First' || (i % 997), 'Last' || (i % 991),
                'SrchPerf ' || ($4::text[])[1 + i % 10] || ' ' || ($4::text[])[1 + (i / 10) % 10] || ' ' || i,
                $3::uuid, 'services', 'new', now(), now()
           FROM generate_series(1, $5) AS i`,
        [SEEDED_TENANT, manager, INBOUND_WEBSITE, WORDS, ROWS],
      );
      await client.query('VACUUM ANALYZE lead');
    });
  }, 600_000);

  afterAll(async () => {
    await asSuperuser((client) => client.query(`DELETE FROM lead WHERE company LIKE 'SrchPerf %'`));
    await pool.end();
  }, 600_000);

  it('NFR-01: the lead group uses idx_lead_search, not a sequential scan', async () => {
    const plan = await asSuperuser(async (client) => {
      const result = await client.query<{ 'QUERY PLAN': string }>(
        `EXPLAIN SELECT l.id FROM lead l, to_tsquery('simple', 'cedar:* & haven:*') query
          WHERE l.tenant_id = $1::uuid AND l.deleted_at IS NULL AND l.merged_into_id IS NULL
            AND (l.search_vector @@ query OR l.company % 'cedar haven')
          ORDER BY ts_rank(l.search_vector, query) DESC LIMIT 5`,
        [SEEDED_TENANT],
      );
      return result.rows.map((row) => row['QUERY PLAN']).join('\n');
    });
    expect(plan).toContain('idx_lead_search');
    expect(plan).not.toMatch(/Seq Scan on lead/);
  });

  /**
   * NFR-01: `@@` (ts_match_vq) is not LEAKPROOF, so under RLS as crm_app it can
   * never be an index condition. search_lead_ids runs as crm_search (BYPASSRLS)
   * and filters the tenant itself; its body must be served by idx_lead_search.
   * The body is EXPLAINed as crm_search with the tenant set — the same role,
   * setting and statement the function executes.
   */
  it('NFR-01: search_lead_ids is served by a Bitmap Index Scan on idx_lead_search, and the app statement goes through it', async () => {
    const pg = await import('pg');
    const captured: string[] = [];
    const original = pg.default.Client.prototype.query;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (pg.default.Client.prototype as any).query = function (this: unknown, text: unknown, values?: unknown) {
      if (typeof text === 'string' && /FROM lead l/.test(text)) captured.push(text);
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      return (original as any).call(this, text, values);
    };
    try {
      await asUser(manager, () => search.search(principal, 'cedar hav'));
    } finally {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      (pg.default.Client.prototype as any).query = original;
    }
    expect(captured[0]).toContain('search_lead_ids($1, $4)');
    expect(captured[0]).not.toContain('@@');

    const plan = await asSuperuser(async (client) => {
      await client.query('BEGIN');
      await client.query(`SELECT set_config('app.tenant_id', $1, true)`, [SEEDED_TENANT]);
      await client.query('SET LOCAL ROLE crm_search');
      const rows = (
        await client.query<{ 'QUERY PLAN': string }>(
          `EXPLAIN (ANALYZE, BUFFERS)
           SELECT l.id, ts_rank(l.search_vector, q)
             FROM public.lead l, to_tsquery('simple', $1) q
            WHERE l.tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid
              AND l.deleted_at IS NULL
              AND l.merged_into_id IS NULL
              AND l.search_vector @@ q
            ORDER BY 2 DESC, l.created_at DESC
            LIMIT $2`,
          ['cedar:* & hav:*', 5],
        )
      ).rows;
      await client.query('ROLLBACK');
      return rows.map((row) => row['QUERY PLAN']).join('\n');
    });
    console.log(`\n--- search_lead_ids body, as crm_search ---\n${plan}`);

    expect(plan).toMatch(/Bitmap Index Scan on idx_lead_search/);
    expect(plan).not.toMatch(/Seq Scan on lead/);
  });

  it('FR-12.1 / ADR-05: with tenant A in scope, a term that exists only in tenant B returns nothing', async () => {
    const other = await seedSecondTenant();
    const term = `zephyrquill${newId().slice(-8).replace(/-/g, '')}`;
    try {
      await asSuperuser((client) =>
        client.query(
          `INSERT INTO lead (id, tenant_id, owner_id, company, source_id, business_line, status, created_at, updated_at)
           SELECT $1, $2, $3, $4, s.id, 'services', 'new', now(), now()
             FROM lead_source s WHERE s.tenant_id = $2 LIMIT 1`,
          [newId(), other.tenantId, other.userId, `${term} Holdings`],
        ),
      );
      const inserted = await asSuperuser((client) =>
        client.query(`SELECT count(*)::int AS n FROM lead WHERE tenant_id = $1 AND company = $2`, [other.tenantId, `${term} Holdings`]),
      );
      expect(inserted.rows[0]!.n).toBe(1);

      const db = new TenantDb(pool);
      // Straight at the function, as crm_app, tenant A in scope.
      const direct = await asUser(manager, () =>
        db.read('search.crossTenant', async ({ client }) =>
          (await client.query(`SELECT id FROM search_lead_ids($1, 50)`, [`${term}:*`])).rows,
        ),
      );
      expect(direct).toEqual([]);

      // And through the service.
      const result = await asUser(manager, () => search.search(principal, term));
      expect(result.lead ?? []).toEqual([]);

      // The row is findable — just not from here.
      const fromB = await asSuperuser(async (client) => {
        await client.query('BEGIN');
        await client.query(`SELECT set_config('app.tenant_id', $1, true)`, [other.tenantId]);
        const rows = (await client.query(`SELECT id FROM search_lead_ids($1, 50)`, [`${term}:*`])).rows;
        await client.query('ROLLBACK');
        return rows;
      });
      expect(fromB).toHaveLength(1);
    } finally {
      await removeTenant(other.tenantId);
    }
  });

  it('FR-12.1 / ADR-05: a search function called with no tenant in scope refuses to run', async () => {
    const client = await pool.connect();
    try {
      await expect(client.query(`SELECT id FROM search_lead_ids('cedar:*', 5)`)).rejects.toThrow(/without app.tenant_id/);
    } finally {
      client.release();
    }
  });

  it('FR-12.1: p95 under 500 ms across 30 typeahead queries', async () => {
    const timings: number[] = [];
    for (let i = 0; i < 30; i += 1) {
      const q = `${WORDS[i % 10]!.slice(0, 3 + (i % 3))} ${WORDS[(i + 3) % 10]!.slice(0, 3)}`;
      const started = performance.now();
      await asUser(manager, () => search.search(principal, q));
      timings.push(performance.now() - started);
    }
    timings.sort((a, b) => a - b);
    const p95 = timings[Math.ceil(timings.length * 0.95) - 1]!;
    console.log(`FR-12.1 typeahead timings: p50 ${timings[14]!.toFixed(0)} ms, p95 ${p95.toFixed(0)} ms, max ${timings[29]!.toFixed(0)} ms`);
    expect(p95, `p95 ${p95.toFixed(0)} ms`).toBeLessThan(500);
  });
});
