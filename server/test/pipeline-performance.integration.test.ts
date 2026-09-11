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
  accountInput,
  buildAccountHarness,
  PIPELINE,
  SEEDED_TENANT,
  type AccountHarness,
} from './support/account-fixture.js';

/**
 * FR-04.3 / NFR-01 — the Kanban board at 20,000 open deals.
 *
 * The board is the one screen that reads the whole pipeline at once: every
 * stage, every card, and a per-stage sum. That makes it the query most likely
 * to quietly become a sequential scan, and the scan would be invisible until
 * the pipeline is real.
 *
 * So the assertion is on the PLAN, not only the clock. A sequential scan over
 * 20k rows still finishes in milliseconds on a laptop, which means a timing
 * test alone would pass while the thing it exists to catch was already broken.
 * `idx_opp_board` covers the query — (tenant, pipeline, stage) with the card
 * fields and `amount_base` INCLUDEd — and this test fails the moment someone
 * reorders or trims it.
 *
 * The seed is one `generate_series` INSERT rather than 20,000 service calls:
 * the read path is what is under test.
 */
describe.runIf(inject('containersAvailable'))('pipeline: board performance', () => {
  let h: AccountHarness;
  let owner: Uuid;
  let team: Uuid;
  let principal: SecurityPrincipal;
  let accountId: Uuid;

  /** Enough that a bad plan is unmistakable without making the suite unusable. */
  const SEEDED_DEALS = 20_000;
  const P95_BUDGET_MS = 2_000;
  const SAMPLES = 10;

  beforeAll(async () => {
    h = buildAccountHarness();

    team = await seedTeam(`board-perf-team-${newId().slice(-8)}`);
    owner = await seedUser({
      email: `board.perf.${newId().slice(-8)}@medro.test`,
      roleId: ROLE.salesManager,
      teamId: team,
    });

    principal = (await asUser(owner, () =>
      h.access.loadPrincipal(owner, newId()),
    ))!;

    const created = await asUser(owner, () =>
      h.accounts.create(principal, accountInput({ name: 'Board Perf Co' })),
    );
    accountId = created.accountId!;

    await asSuperuser(async (client) => {
      // Spread across the five OPEN stages of the Services pipeline, because a
      // board with every card in one column would not exercise the per-stage
      // grouping at all.
      await client.query(
        `INSERT INTO opportunity
           (id, tenant_id, owner_id, owner_team_id, account_id, pipeline_id,
            stage_id, name, amount, currency, amount_base, probability,
            forecast_category, business_line, status, custom_fields,
            qualification, stage_entered_at, created_at, updated_at)
         SELECT
           -- A v7-shaped id per row, time-ordered exactly as the application's
           -- own ids are (ADR-04), so the index inserts at the right edge.
           (lpad(to_hex(i), 8, '0') || '-0001-7000-8000-' || lpad(to_hex(i), 12, '0'))::uuid,
           $1::uuid, $2::uuid, $3::uuid, $4::uuid, $5::uuid,
           s.id,
           'Perf Deal ' || i,
           (10000 + (i % 500) * 1000)::numeric,
           'INR',
           (10000 + (i % 500) * 1000)::numeric,
           s.probability,
           'pipeline'::forecast_cat,
           'services'::business_line,
           'open'::opp_status,
           '{}'::jsonb, '{}'::jsonb,
           now() - (i || ' minutes')::interval,
           now() - (i || ' minutes')::interval,
           now()
         FROM generate_series(1, $6) AS i
         JOIN LATERAL (
           SELECT id, probability FROM stage
            WHERE pipeline_id = $5::uuid AND kind = 'open'
            ORDER BY position
            OFFSET (i % 5) LIMIT 1
         ) AS s ON true`,
        [
          SEEDED_TENANT,
          owner,
          team,
          accountId,
          PIPELINE.services,
          SEEDED_DEALS,
        ],
      );

      // VACUUM ANALYZE, not just ANALYZE. Statistics are what stop the planner
      // guessing, and the visibility map is what makes an index-only scan
      // possible at all — without it every index hit still visits the heap and
      // the aggregate degrades to a sequential scan for reasons that have
      // nothing to do with the index. In production autovacuum does both.
      await client.query('VACUUM ANALYZE opportunity');
    });
  }, 300_000);

  afterAll(async () => {
    await asSuperuser((client) =>
      client.query(`DELETE FROM opportunity WHERE name LIKE 'Perf Deal %'`),
    );
    await h.close();
    // A generous budget, and it earns it: the whole suite shares one database,
    // so this delete can be competing with the activity suite's teardown of
    // 500k rows. The work itself is seconds; the contention is what is slow.
  }, 600_000);

  it('NFR-01: the table really holds 20k open deals', async () => {
    const row = await asSuperuser((client) =>
      client.query<{ total: string }>(
        `SELECT count(*)::text AS total FROM opportunity
          WHERE name LIKE 'Perf Deal %'`,
      ),
    );
    expect(Number(row.rows[0]!.total)).toBe(SEEDED_DEALS);
  });

  it('FR-04.3: the board CARD query plan has no sequential scan at 20k open deals', async () => {
    // The shape the service runs: a LATERAL top-N per stage, which walks
    // `idx_opp_board` in created_at order and stops at the column's page size.
    //
    // The first version of the board was a single pass with window functions,
    // and it fetched every open deal in the pipeline before it could rank any
    // of them — correctly planned as a sequential scan, and 20k rows across the
    // wire to render 50 cards a column. This assertion is what caught it; the
    // timing test alongside passed the whole time.
    const plan = await asSuperuser((client) =>
      client.query<{ 'QUERY PLAN': string }>(
        `EXPLAIN
         SELECT c.id
           FROM stage s
           JOIN LATERAL (
             SELECT o.id, o.created_at
               FROM opportunity o
              WHERE o.tenant_id = $1::uuid
                AND o.pipeline_id = $2::uuid
                AND o.stage_id = s.id
                AND o.deleted_at IS NULL
                AND o.status = 'open'
              ORDER BY o.created_at DESC
              LIMIT 50
           ) AS c ON true
          WHERE s.pipeline_id = $2::uuid AND s.deleted_at IS NULL
          ORDER BY s.position, c.created_at DESC`,
        [SEEDED_TENANT, PIPELINE.services],
      ),
    );

    const text = plan.rows.map((row) => row['QUERY PLAN']).join('\n');
    console.log(text);

    expect(text).not.toMatch(/Seq Scan on opportunity/);
    expect(text).toMatch(/idx_opp_board/);
  });

  it('FR-04.3: the board TOTALS are aggregated in the database, not in the app', async () => {
    const plan = await asSuperuser((client) =>
      client.query<{ 'QUERY PLAN': string }>(
        `EXPLAIN
         SELECT o.stage_id, count(*), sum(o.amount_base),
                sum(o.amount_base * o.probability / 100.0)
           FROM opportunity o
          WHERE o.tenant_id = $1::uuid
            AND o.pipeline_id = $2::uuid
            AND o.deleted_at IS NULL
            AND o.status = 'open'
          GROUP BY o.stage_id`,
        [SEEDED_TENANT, PIPELINE.services],
      ),
    );

    const text = plan.rows.map((row) => row['QUERY PLAN']).join('\n');
    console.log(text);

    // A hash aggregate: seven rows come back, one per stage, whatever the
    // pipeline holds. That is the property worth pinning — the failure mode is
    // an app that fetches 20k rows to add them up, not a particular scan.
    //
    // Deliberately NOT asserting that the index is used. A GROUP BY over every
    // open deal in a pipeline reads all of them by definition, so when one
    // pipeline IS most of the table — as it is in this fixture — a sequential
    // scan is genuinely the cheaper plan and the planner is right to take it.
    // `idx_opp_board` earns its keep on the card query above, and on this one
    // once three pipelines share the table.
    expect(text).toMatch(/Aggregate/);
    expect(text).not.toMatch(/Sort Key/);
  });

  it('FR-04.3: the board loads under the 2 s p95 at 20k open deals', async () => {
    const durations: number[] = [];

    for (let sample = 0; sample < SAMPLES; sample += 1) {
      const started = performance.now();
      const board = await asUser(owner, () =>
        h.boards.board(principal, 'services'),
      );
      durations.push(performance.now() - started);

      // At least the seven seeded stages; the admin suite may have added one,
      // which is its business and not this test's.
      expect(board.columns.length).toBeGreaterThanOrEqual(7);
      expect(board.totals.count).toBeGreaterThanOrEqual(SEEDED_DEALS);
    }

    const p95 = percentile(durations, 95);
    console.log(
      `Board p95 ${p95.toFixed(1)}ms (median ${percentile(durations, 50).toFixed(1)}ms) ` +
        `over ${SAMPLES} samples at ${SEEDED_DEALS} open deals`,
    );
    expect(p95).toBeLessThan(P95_BUDGET_MS);
  });

  it('FR-04.6: the forecast aggregate stays under budget at 20k open deals', async () => {
    const started = performance.now();
    const buckets = await asUser(owner, () =>
      h.forecast.forecast(principal, { granularity: 'quarter' }),
    );
    const elapsed = performance.now() - started;

    console.log(`Forecast ${elapsed.toFixed(1)}ms at ${SEEDED_DEALS} open deals`);
    expect(buckets.length).toBeGreaterThan(0);
    expect(elapsed).toBeLessThan(P95_BUDGET_MS);
  });

  it('FR-04.4: the Stale Deals ordering is served by the expression index', async () => {
    const plan = await asSuperuser((client) =>
      client.query<{ 'QUERY PLAN': string }>(
        `EXPLAIN
         SELECT o.id FROM opportunity o
           JOIN stage s ON s.id = o.stage_id
          WHERE o.tenant_id = $1::uuid
            AND o.deleted_at IS NULL
            AND o.status = 'open'
            AND s.stagnation_days IS NOT NULL
            AND coalesce(o.last_activity_at, o.stage_entered_at)
                < now() - (s.stagnation_days || ' days')::interval
          ORDER BY coalesce(o.last_activity_at, o.stage_entered_at) ASC
          LIMIT 200`,
        [SEEDED_TENANT],
      ),
    );

    const text = plan.rows.map((row) => row['QUERY PLAN']).join('\n');
    console.log(text);
    expect(text).not.toMatch(/Seq Scan on opportunity/);
  });
});

/**
 * The nearest-rank percentile.
 *
 * Not an interpolated one: with ten samples, interpolation invents a number
 * between two measurements that were never taken.
 */
function percentile(values: readonly number[], percent: number): number {
  const sorted = [...values].sort((a, b) => a - b);
  const rank = Math.ceil((percent / 100) * sorted.length);
  return sorted[Math.min(rank, sorted.length) - 1]!;
}
