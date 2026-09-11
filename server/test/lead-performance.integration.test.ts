import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { newId, type Uuid } from '../src/shared-kernel/ids/uuidv7.js';
import type { SecurityPrincipal } from '../src/shared-kernel/security/principal.js';
import {
  asSuperuser,
  asUser,
  ROLE,
  seedTeam,
  seedUser,
} from './support/identity-fixture.js';
import {
  buildLeadHarness,
  SOURCE,
  TERRITORY,
  type LeadHarness,
} from './support/lead-fixture.js';

/**
 * NFR-01 / FR-02.11 — "Each view loads in under 2 s at 100k leads."
 *
 * 50,000 leads, then the My Leads view is measured at p95.
 *
 * **Why this test is worth its runtime.** The list path has four things that
 * only misbehave at scale: the ACL predicate, the keyset seek, the partial
 * indexes, and the JSONB column being selected. Each is fine on ten rows. The
 * failure mode this guards against is a sequential scan appearing because an
 * index stopped matching the predicate — which is invisible until the table is
 * big, and then is the whole problem.
 *
 * The seed is one `generate_series` INSERT rather than 50,000 service calls:
 * the thing under test is the READ path, and creating 50,000 leads through the
 * service would take minutes and measure assignment and scoring instead.
 */
describe.runIf(inject('containersAvailable'))('lead: list performance', () => {
  let h: LeadHarness;
  let owner: Uuid;
  let team: Uuid;
  let principal: SecurityPrincipal;

  /** Enough to make a bad plan obvious without making the suite unusable. */
  const SEEDED_LEADS = 50_000;
  /** FR-02.11: "Each view loads in under 2 s at 100k leads." */
  const P95_BUDGET_MS = 2_000;
  const SAMPLES = 20;

  beforeAll(async () => {
    h = buildLeadHarness();
    team = await seedTeam('Perf Team');
    owner = await seedUser({
      email: 'perf.owner@medro.test',
      roleId: ROLE.salesRep,
      teamId: team,
    });

    const other = await seedUser({
      email: 'perf.other@medro.test',
      roleId: ROLE.salesRep,
    });

    await asSuperuser(async (client) => {
      // Half the rows belong to the owner and half to someone else, so the ACL
      // predicate is actually filtering rather than matching everything — a
      // predicate that matches every row would not exercise the index.
      await client.query(
        `INSERT INTO lead
           (id, tenant_id, owner_id, owner_team_id, territory_id, company,
            source_id, business_line, status, score, custom_fields, created_at)
         SELECT
           -- A v7-shaped id per row. Time-ordered, so the index inserts at the
           -- right edge exactly as the application's ids do (ADR-04).
           (
             lpad(to_hex(i), 8, '0') || '-0000-7000-8000-' || lpad(to_hex(i), 12, '0')
           )::uuid,
           '01900000-0000-7000-8000-000000000001',
           CASE WHEN i % 2 = 0 THEN $1::uuid ELSE $2::uuid END,
           CASE WHEN i % 2 = 0 THEN $3::uuid ELSE NULL END,
           $4::uuid,
           'Perf Company ' || i,
           $5::uuid,
           'services',
           (ARRAY['new','contacted','working','qualified'])[1 + (i % 4)]::lead_status,
           i % 101,
           jsonb_build_object('employee_count', 10 + (i % 900)),
           now() - (i || ' minutes')::interval
         FROM generate_series(1, $6) AS i`,
        [owner, other, team, TERRITORY.india, SOURCE.website, SEEDED_LEADS],
      );

      // ANALYZE, because a table this new has no statistics and the planner
      // would choose badly for reasons that have nothing to do with our
      // indexes. A production table is analysed by autovacuum.
      await client.query('ANALYZE lead');
    });

    const loaded = await asUser(owner, () => h.access.loadPrincipal(owner, newId()));
    if (!loaded) throw new Error('no principal');
    principal = loaded;
  }, 300_000);

  afterAll(async () => {
    await asSuperuser((client) =>
      client.query(`DELETE FROM lead WHERE company LIKE 'Perf Company %'`),
    );
    await h.close();
  }, 120_000);

  it('NFR-01: the table really holds 50k leads', async () => {
    const row = await asSuperuser((client) =>
      client.query<{ total: string }>(
        `SELECT count(*)::text AS total FROM lead WHERE company LIKE 'Perf Company %'`,
      ),
    );
    expect(Number(row.rows[0]!.total)).toBe(SEEDED_LEADS);
  });

  it('FR-02.11: My Leads loads under a 2 s p95 at 50k leads', async () => {
    const durations: number[] = [];

    for (let sample = 0; sample < SAMPLES; sample += 1) {
      const started = performance.now();
      const page = await asUser(owner, () =>
        h.lists.list(principal, { viewKey: 'my_leads', limit: 50 }),
      );
      durations.push(performance.now() - started);

      expect(page.items).toHaveLength(50);
      // The ACL is doing its job, not just returning everything.
      expect(page.items.every((row) => row.ownerId === owner)).toBe(true);
    }

    const p95 = percentile(durations, 95);
    // Logged because a number close to the budget is worth seeing in CI output
    // before it becomes a failure.
    console.log(
      `My Leads p95 ${p95.toFixed(1)}ms (median ${percentile(durations, 50).toFixed(1)}ms) over ${SAMPLES} samples at ${SEEDED_LEADS} leads`,
    );

    expect(p95).toBeLessThan(P95_BUDGET_MS);
  }, 120_000);

  it('FR-02.11: the Hot view stays under budget at 50k leads', async () => {
    // A different index (score) and a different selectivity.
    const durations: number[] = [];
    for (let sample = 0; sample < SAMPLES; sample += 1) {
      const started = performance.now();
      await asUser(owner, () => h.lists.list(principal, { viewKey: 'hot', limit: 50 }));
      durations.push(performance.now() - started);
    }

    const p95 = percentile(durations, 95);
    console.log(`Hot p95 ${p95.toFixed(1)}ms at ${SEEDED_LEADS} leads`);
    expect(p95).toBeLessThan(P95_BUDGET_MS);
  }, 120_000);

  it('NFR-01: paging deep into the list does not degrade', async () => {
    // The point of keyset over OFFSET. With OFFSET, page 100 walks and discards
    // 99 pages and this test would show it.
    let cursor: string | null = null;
    const durations: number[] = [];

    for (let page = 0; page < 20; page += 1) {
      const started = performance.now();
      const result: { items: unknown[]; nextCursor: string | null } = await asUser(
        owner,
        () =>
          h.lists.list(principal, {
            viewKey: 'my_leads',
            limit: 50,
            ...(cursor ? { cursor } : {}),
          }),
      );
      durations.push(performance.now() - started);
      cursor = result.nextCursor;
      if (!cursor) break;
    }

    const first = durations[0]!;
    const last = durations.at(-1)!;

    console.log(
      `Page 1 ${first.toFixed(1)}ms, page ${durations.length} ${last.toFixed(1)}ms`,
    );

    expect(percentile(durations, 95)).toBeLessThan(P95_BUDGET_MS);
    // Deep pages cost roughly what shallow ones do. The generous multiplier is
    // deliberate: this asserts the ABSENCE of linear growth, not a precise
    // ratio, and a tight bound would fail on a noisy CI box.
    expect(last).toBeLessThan(Math.max(first * 5, 250));
  }, 120_000);

  it('NFR-01: the My Leads plan uses an index, not a sequential scan', async () => {
    // The p95 assertions above would eventually catch a bad plan, but only once
    // the table is big enough. This catches it directly and says why.
    const plan = await asSuperuser((client) =>
      client.query<{ 'QUERY PLAN': string }>(
        `EXPLAIN SELECT id, company, status, score, created_at
           FROM lead
          WHERE tenant_id = '01900000-0000-7000-8000-000000000001'
            AND owner_id = $1
            AND deleted_at IS NULL
            AND merged_into_id IS NULL
          ORDER BY created_at DESC, id DESC
          LIMIT 51`,
        [owner],
      ),
    );

    const text = plan.rows.map((row) => row['QUERY PLAN']).join('\n');
    console.log(text);
    expect(text).not.toMatch(/Seq Scan on lead/);
  });
});

/**
 * The nearest-rank percentile.
 *
 * p95 rather than a mean, because NFR-01 is written as a p95 and an average
 * hides exactly the occasional slow request a user notices.
 */
function percentile(values: readonly number[], p: number): number {
  const sorted = [...values].sort((a, b) => a - b);
  const index = Math.ceil((p / 100) * sorted.length) - 1;
  return sorted[Math.max(0, Math.min(index, sorted.length - 1))]!;
}
