import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { newId, type Uuid } from '../src/shared-kernel/ids/uuidv7.js';
import type { SecurityPrincipal } from '../src/shared-kernel/security/principal.js';
import { asSuperuser, asUser, ROLE, seedUser } from './support/identity-fixture.js';
import {
  buildActivityHarness,
  SEEDED_TENANT,
  type ActivityHarness,
} from './support/activity-fixture.js';

/**
 * FR-05.1 / NFR-01 — the timeline at 500,000 activities across six partitions.
 *
 * `activity` is sized at 10M rows by NFR-01 and is read on every record's
 * detail page, so it is the query most likely to quietly become a sequential
 * scan. Partitioning is what keeps the hot months small — but only if the
 * planner can prune to them and then walk the index inside.
 *
 * **The plan assertion is the point, not the clock.** A sequential scan over
 * 500k narrow rows still finishes in a second or two on a laptop, so a timing
 * test alone would pass while the thing it exists to catch was already broken.
 * That is not hypothetical: exactly this happened to the FR-04.3 board, where
 * the timing test was comfortably green and the plan was a full scan.
 *
 * The seed is one `generate_series` INSERT per month rather than 500,000
 * service calls: the read path is what is under test.
 */
describe.runIf(inject('containersAvailable'))('activity: timeline performance', () => {
  let h: ActivityHarness;
  let user: Uuid;
  let principal: SecurityPrincipal;

  /** The record whose timeline is measured. */
  const HOT_LEAD = '01a00000-0000-7000-8000-000000000001' as Uuid;

  const SEEDED_ACTIVITIES = 500_000;
  const MONTHS = 6;
  const P95_BUDGET_MS = 2_000;
  const SAMPLES = 10;

  beforeAll(async () => {
    h = buildActivityHarness();

    user = await seedUser({
      email: `timeline.perf.${newId().slice(-8)}@medro.test`,
      roleId: ROLE.salesManager,
    });
    principal = (await asUser(user, () =>
      h.access.loadPrincipal(user, newId()),
    ))!;

    await asSuperuser(async (client) => {
      // Six months of partitions: three behind, the current one, and two ahead.
      // The maintenance job only ever creates forward, so the back months are
      // made here.
      for (let offset = -3; offset <= 2; offset += 1) {
        const start = new Date();
        start.setUTCDate(1);
        start.setUTCHours(0, 0, 0, 0);
        start.setUTCMonth(start.getUTCMonth() + offset);
        const end = new Date(start);
        end.setUTCMonth(end.getUTCMonth() + 1);

        const name = `activity_${start.getUTCFullYear()}_${String(
          start.getUTCMonth() + 1,
        ).padStart(2, '0')}`;

        await client.query(
          `CREATE TABLE IF NOT EXISTS ${name} PARTITION OF activity
             FOR VALUES FROM ('${start.toISOString().slice(0, 10)}')
                          TO ('${end.toISOString().slice(0, 10)}')`,
        );
      }

      const perMonth = Math.floor(SEEDED_ACTIVITIES / MONTHS);

      for (let offset = -3; offset <= 2; offset += 1) {
        const monthStart = new Date();
        monthStart.setUTCDate(1);
        monthStart.setUTCHours(0, 0, 0, 0);
        monthStart.setUTCMonth(monthStart.getUTCMonth() + offset);

        // One in fifty belongs to the record under test, so the index is
        // actually filtering rather than matching everything — a predicate that
        // matched every row would not exercise it.
        await client.query(
          `INSERT INTO activity
             (id, tenant_id, type, related_type, related_id, subject,
              is_system, user_id, metadata, occurred_at, created_at, updated_at)
           SELECT
             (lpad(to_hex(i + $5), 8, '0') || '-0002-7000-8000-'
                || lpad(to_hex(i), 12, '0'))::uuid,
             $1::uuid,
             (ARRAY['call','meeting','note','email','system'])[1 + (i % 5)]::activity_type,
             'lead'::related_type,
             CASE WHEN i % 50 = 0 THEN $2::uuid
                  ELSE ('01a00000-0000-7000-8000-' || lpad(to_hex(i), 12, '0'))::uuid
             END,
             'Perf activity ' || i,
             (i % 5 = 4),
             CASE WHEN i % 3 = 0 THEN $3::uuid ELSE NULL END,
             '{}'::jsonb,
             $4::timestamptz + ((i % 27) || ' days')::interval
                             + ((i % 1440) || ' minutes')::interval,
             now(), now()
           FROM generate_series(1, $6) AS i`,
          [
            SEEDED_TENANT,
            HOT_LEAD,
            user,
            monthStart.toISOString(),
            (offset + 3) * perMonth,
            perMonth,
          ],
        );
      }

      // VACUUM ANALYZE, not just ANALYZE: statistics stop the planner guessing,
      // and the visibility map is what makes an index-only scan possible at
      // all. In production autovacuum does both.
      await client.query('VACUUM ANALYZE activity');
    });
  }, 900_000);

  afterAll(async () => {
    await asSuperuser((client) =>
      client.query(`DELETE FROM activity WHERE subject LIKE 'Perf activity %'`),
    );
    await h.close();
  }, 600_000);

  it('NFR-01: the table really holds 500k activities across six partitions', async () => {
    const counts = await asSuperuser((client) =>
      client.query<{ total: string; partitions: string }>(
        `SELECT
           (SELECT count(*)::text FROM activity
             WHERE subject LIKE 'Perf activity %') AS total,
           (SELECT count(*)::text FROM pg_inherits i
              JOIN pg_class parent ON parent.oid = i.inhparent
             WHERE parent.relname = 'activity') AS partitions`,
      ),
    );

    expect(Number(counts.rows[0]!.total)).toBeGreaterThanOrEqual(
      SEEDED_ACTIVITIES - MONTHS,
    );
    expect(Number(counts.rows[0]!.partitions)).toBeGreaterThanOrEqual(MONTHS);
  });

  it('FR-05.1: the timeline query plan has NO sequential scan at 500k activities', async () => {
    const plan = await asSuperuser((client) =>
      client.query<{ 'QUERY PLAN': string }>(
        `EXPLAIN
         SELECT a.id, a.type, a.subject, a.occurred_at
           FROM activity a
          WHERE a.tenant_id = $1::uuid
            AND a.related_type = 'lead'::related_type
            AND a.related_id = $2::uuid
            AND a.deleted_at IS NULL
          ORDER BY a.occurred_at DESC, a.id DESC
          LIMIT 51`,
        [SEEDED_TENANT, HOT_LEAD],
      ),
    );

    const text = plan.rows.map((row) => row['QUERY PLAN']).join('\n');
    console.log(text);

    expect(text).not.toMatch(/Seq Scan on activity/);
    // A partitioned index is created per partition with a GENERATED name — the
    // parent's `idx_activity_timeline` never appears in a plan. What the plan
    // shows is `activity_<month>_tenant_id_related_type_related_id_occurred_idx`,
    // which is that index on the partition the query pruned to.
    expect(text).toMatch(
      /Index Scan.*activity_\d{4}_\d{2}_tenant_id_related_type_related_id_occurred/,
    );
  });

  it('FR-05.1: filtering by type also uses an index, not a scan', async () => {
    const plan = await asSuperuser((client) =>
      client.query<{ 'QUERY PLAN': string }>(
        `EXPLAIN
         SELECT a.id FROM activity a
          WHERE a.tenant_id = $1::uuid
            AND a.related_type = 'lead'::related_type
            AND a.related_id = $2::uuid
            AND a.type = 'call'::activity_type
            AND a.deleted_at IS NULL
          ORDER BY a.occurred_at DESC
          LIMIT 51`,
        [SEEDED_TENANT, HOT_LEAD],
      ),
    );

    const text = plan.rows.map((row) => row['QUERY PLAN']).join('\n');
    console.log(text);

    // The second index exists precisely so adding `type` does not fall back to
    // a scan — widening the first would have broken the unfiltered timeline.
    expect(text).not.toMatch(/Seq Scan on activity/);
    expect(text).toMatch(/Index Scan.*activity_\d{4}_\d{2}_tenant_id_related/);
  });

  it('FR-05.1: the timeline loads under the 2 s p95 at 500k activities', async () => {
    const durations: number[] = [];

    for (let sample = 0; sample < SAMPLES; sample += 1) {
      const started = performance.now();
      const page = await asUser(user, () =>
        h.activities.timeline(principal, 'lead', HOT_LEAD),
      );
      durations.push(performance.now() - started);

      expect(page.items).toHaveLength(50);
    }

    const p95 = percentile(durations, 95);
    console.log(
      `Timeline p95 ${p95.toFixed(1)}ms (median ${percentile(durations, 50).toFixed(1)}ms) ` +
        `over ${SAMPLES} samples at ${SEEDED_ACTIVITIES} activities`,
    );
    expect(p95).toBeLessThan(P95_BUDGET_MS);
  });

  it('FR-05.1: paging deep into the timeline does not degrade', async () => {
    let cursor: string | null = null;
    let firstPage = 0;
    let tenthPage = 0;

    for (let page = 0; page < 10; page += 1) {
      const started = performance.now();
      const result: Awaited<ReturnType<typeof h.activities.timeline>> =
        await asUser(user, () =>
          h.activities.timeline(principal, 'lead', HOT_LEAD, {
            cursor: cursor ?? undefined,
          }),
        );
      const elapsed = performance.now() - started;

      if (page === 0) firstPage = elapsed;
      if (page === 9) tenthPage = elapsed;

      cursor = result.nextCursor;
      if (!cursor) break;
    }

    console.log(
      `Page 1 ${firstPage.toFixed(1)}ms, page 10 ${tenthPage.toFixed(1)}ms`,
    );
    // Keyset paging seeks; it does not walk and discard. The tenth page should
    // cost about what the first did.
    expect(tenthPage).toBeLessThan(P95_BUDGET_MS);
  });

  it('NFR-01: the planner prunes to the partitions a date range touches', async () => {
    const plan = await asSuperuser((client) =>
      client.query<{ 'QUERY PLAN': string }>(
        `EXPLAIN
         SELECT count(*) FROM activity a
          WHERE a.tenant_id = $1::uuid
            AND a.occurred_at >= date_trunc('month', now())`,
        [SEEDED_TENANT],
      ),
    );

    const text = plan.rows.map((row) => row['QUERY PLAN']).join('\n');
    console.log(text);

    // A query bounded to this month must not touch last quarter's partitions —
    // that pruning is the whole reason the table is partitioned.
    const threeMonthsAgo = new Date();
    threeMonthsAgo.setUTCMonth(threeMonthsAgo.getUTCMonth() - 3);
    const oldPartition = `activity_${threeMonthsAgo.getUTCFullYear()}_${String(
      threeMonthsAgo.getUTCMonth() + 1,
    ).padStart(2, '0')}`;

    expect(text).not.toContain(oldPartition);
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
