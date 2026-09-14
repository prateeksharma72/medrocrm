import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { inject } from 'vitest';
import { createPool } from '../src/shared-kernel/db/pools.js';
import { TenantDb } from '../src/shared-kernel/db/tenant-db.js';
import { newId, type Uuid } from '../src/shared-kernel/ids/uuidv7.js';
import type { SecurityPrincipal } from '../src/shared-kernel/security/principal.js';
import { TenantDirectory } from '../src/shared-kernel/tenant/tenant-directory.js';
import { AccessService } from '../src/modules/identity/internal/service/access.service.js';
import { DashboardService } from '../src/modules/reporting/internal/service/dashboard.service.js';
import { ReportService } from '../src/modules/reporting/internal/service/report.service.js';
import { ReadModelRefresher } from '../src/modules/reporting/internal/service/read-model.refresher.js';
import { reportFiltersSchema } from '../src/modules/reporting/dto/reporting.dto.js';
import { toCsv } from '../src/modules/reporting/internal/service/report-sql.js';
import { asSuperuser, asUser, ROLE, seedTeam, seedUser } from './support/identity-fixture.js';
import { PIPELINE, SEEDED_TENANT, STAGE, TERRITORY } from './support/account-fixture.js';

/**
 * FR-09.1 role dashboards and FR-09.2 standard reports.
 *
 * The primary tenant is shared with every other suite, so the fixture here is
 * two dedicated reps and every assertion is filtered to them. The numbers below
 * are the fixture's, worked by hand:
 *
 *   rep A — leads: 4 today (1 breached, 1 contacted in time, 1 qualified,
 *           1 converted). Deals: open ₹3,00,000 at Proposal Sent (45%),
 *           won ₹2,00,000, lost ₹1,00,000 to a competitor. Quota ₹10,00,000
 *           revenue and 10 meetings this quarter. 3 calls of 5 minutes and
 *           2 meetings today. One overdue task, one due later today.
 *           A subscription at ₹19,900 MRR, up from ₹15,000 this month,
 *           renewing in 30 days.
 *   rep B — an open ₹9,00,000 deal in another team, which rep A must never see.
 */
const INBOUND_WEBSITE = '01900000-0011-7000-8000-000000000004';

describe('reporting: dashboards and standard reports', () => {
  let pool: ReturnType<typeof createPool>;
  let db: TenantDb;
  let access: AccessService;
  let dashboards: DashboardService;
  let reports: ReportService;
  let refresher: ReadModelRefresher;

  let manager: Uuid;
  let repA: Uuid;
  let repB: Uuid;
  let managerP: SecurityPrincipal;
  let repAP: SecurityPrincipal;
  let repBP: SecurityPrincipal;

  const ids = {
    account: newId(),
    openDeal: newId(),
    wonDeal: newId(),
    lostDeal: newId(),
    otherDeal: newId(),
    competitor: newId(),
    subscription: newId(),
    breachedLead: newId(),
    leads: [newId(), newId(), newId(), newId(), newId(), newId()],
  };
  let lossReasonLabel = '';

  const today = new Date().toISOString().slice(0, 10);
  const filters = (extra: Record<string, unknown> = {}) =>
    reportFiltersSchema.parse({ from: today, to: today, ...extra });

  const principalOf = async (userId: Uuid): Promise<SecurityPrincipal> =>
    (await asUser(userId, () => access.loadPrincipal(userId, newId())))!;

  beforeAll(async () => {
    pool = createPool({ connectionString: inject('databaseUrl'), role: 'app', runtime: 'web' });
    db = new TenantDb(pool);
    access = new AccessService(db);
    dashboards = new DashboardService(db, access);
    reports = new ReportService(db, access);
    refresher = new ReadModelRefresher(db, new TenantDirectory([SEEDED_TENANT]));

    const suffix = newId().slice(-8);
    const teamA = await seedTeam(`rpt-team-a-${suffix}`);
    const teamB = await seedTeam(`rpt-team-b-${suffix}`);
    manager = await seedUser({ email: `rpt.manager.${suffix}@medro.test`, roleId: ROLE.salesManager });
    repA = await seedUser({ email: `rpt.a.${suffix}@medro.test`, roleId: ROLE.salesRep, teamId: teamA });
    repB = await seedUser({ email: `rpt.b.${suffix}@medro.test`, roleId: ROLE.salesRep, teamId: teamB });
    managerP = await principalOf(manager);
    repAP = await principalOf(repA);
    repBP = await principalOf(repB);

    await asSuperuser(async (client) => {
      const reason = await client.query<{ id: string; label: string }>(
        `SELECT v.id, v.label FROM picklist_value v JOIN picklist p ON p.id = v.picklist_id
          WHERE p.key = 'loss_reason' AND v.tenant_id = $1 LIMIT 1`,
        [SEEDED_TENANT],
      );
      lossReasonLabel = reason.rows[0]!.label;

      await client.query(
        `INSERT INTO competitor (id, tenant_id, name, active, created_at, updated_at)
         VALUES ($1, $2, $3, true, now(), now())`,
        [ids.competitor, SEEDED_TENANT, `Rival ${suffix}`],
      );
      await client.query(
        `INSERT INTO account (id, tenant_id, owner_id, owner_team_id, territory_id, name, type, created_at, updated_at)
         VALUES ($1, $2, $3, $4, $5, $6, 'customer', now(), now())`,
        [ids.account, SEEDED_TENANT, repA, teamA, TERRITORY.india, `Report Co ${suffix}`],
      );

      // Leads — the funnel and the SLA.
      const lead = (id: string, owner: string, team: string, status: string, sla: string) =>
        client.query(
          `INSERT INTO lead
             (id, tenant_id, owner_id, owner_team_id, territory_id, company, source_id,
              business_line, status, sla_due_at, sla_first_touch_at, sla_breached_at,
              created_at, updated_at)
           VALUES ($1, $2, $3, $4, $5, $6, $7, 'services', $8,
                   now() + interval '1 hour', ${sla}, now(), now())`,
          [id, SEEDED_TENANT, owner, team, TERRITORY.india, `Rpt Lead ${id.slice(-6)}`, INBOUND_WEBSITE, status],
        );
      await lead(ids.breachedLead, repA, teamA, 'new', `NULL, now()`);
      await lead(ids.leads[0]!, repA, teamA, 'contacted', `now() + interval '10 minutes', NULL`);
      await lead(ids.leads[1]!, repA, teamA, 'qualified', `NULL, NULL`);
      await lead(ids.leads[2]!, repA, teamA, 'converted', `NULL, NULL`);
      await lead(ids.leads[3]!, repB, teamB, 'new', `NULL, NULL`);
      await lead(ids.leads[4]!, repB, teamB, 'new', `NULL, NULL`);

      // Deals.
      const deal = (
        id: string,
        owner: string,
        team: string,
        stage: string,
        amount: number,
        probability: number,
        status: string,
        extra: { wonAt?: boolean; lostAt?: boolean; lossReason?: string; competitor?: string } = {},
      ) =>
        client.query(
          `INSERT INTO opportunity
             (id, tenant_id, owner_id, owner_team_id, account_id, pipeline_id, stage_id, name,
              amount, currency, amount_base, probability, forecast_category, business_line,
              status, expected_close, won_at, lost_at, loss_reason_id, competitor_id,
              po_number, qualification, custom_fields, stage_entered_at, created_at, updated_at)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, 'INR', $9, $10, 'pipeline', 'services',
                   $11, current_date, $12, $13, $14, $15, $16, '{}', '{}', now(),
                   now() - interval '20 days', now())`,
          [
            id, SEEDED_TENANT, owner, team, ids.account, PIPELINE.services, stage,
            `Rpt Deal ${id.slice(-6)}`, amount, probability, status,
            extra.wonAt ? new Date() : null, extra.lostAt ? new Date() : null,
            extra.lossReason ?? null, extra.competitor ?? null,
            // FR-04.8's close evidence: a won deal carries a PO or a signed document.
            extra.wonAt ? 'PO-RPT-1' : null,
          ],
        );
      await deal(ids.openDeal, repA, teamA, STAGE.servicesProposal, 300_000, 45, 'open');
      await deal(ids.wonDeal, repA, teamA, STAGE.servicesWon, 200_000, 100, 'won', { wonAt: true });
      await deal(ids.lostDeal, repA, teamA, STAGE.servicesLost, 100_000, 0, 'lost', {
        lostAt: true,
        lossReason: reason.rows[0]!.id,
        competitor: ids.competitor,
      });
      await deal(ids.otherDeal, repB, teamB, STAGE.servicesProposal, 900_000, 45, 'open');

      await client.query(
        `INSERT INTO opportunity_stage_history
           (id, tenant_id, opportunity_id, from_stage_id, to_stage_id, hours_in_from_stage, changed_at, changed_by)
         VALUES ($1, $2, $3, $4, $5, 48, now(), $6)`,
        [newId(), SEEDED_TENANT, ids.openDeal, STAGE.servicesDiscovery, STAGE.servicesProposal, repA],
      );

      // Quotas for the current quarter.
      for (const [metric, target] of [['revenue', 1_000_000], ['meetings', 10]] as const) {
        await client.query(
          `INSERT INTO quota
             (id, tenant_id, user_id, period_start, period_end, target_amount_base, metric, created_at, updated_at)
           VALUES ($1, $2, $3, date_trunc('quarter', current_date)::date,
                   (date_trunc('quarter', current_date) + interval '3 months' - interval '1 day')::date,
                   $4, $5, now(), now())`,
          [newId(), SEEDED_TENANT, repA, target, metric],
        );
      }

      // Activities: 3 five-minute calls, 2 meetings.
      for (const [type, duration] of [
        ['call', 300], ['call', 300], ['call', 300], ['meeting', null], ['meeting', null],
      ] as const) {
        await client.query(
          `INSERT INTO activity
             (id, tenant_id, type, related_type, related_id, subject, is_system, user_id,
              duration_seconds, metadata, occurred_at, created_at, updated_at)
           VALUES ($1, $2, $3, 'opportunity', $4, 'Rpt activity', false, $5, $6, '{}', now(), now(), now())`,
          [newId(), SEEDED_TENANT, type, ids.openDeal, repA, duration],
        );
      }

      // Tasks: one overdue, one due later today.
      for (const due of [`now() - interval '1 day'`, `now() + interval '1 minute'`]) {
        await client.query(
          `INSERT INTO task
             (id, tenant_id, title, type, priority, status, assignee_id, assignee_team_id,
              due_at, created_at, updated_at)
           VALUES ($1, $2, 'Rpt task', 'follow_up', 'normal', 'open', $3, $4, ${due}, now(), now())`,
          [newId(), SEEDED_TENANT, repA, teamA],
        );
      }

      // A subscription whose MRR grew this month.
      await client.query(
        `INSERT INTO subscription
           (id, tenant_id, account_id, owner_id, plan, employee_count, mrr, currency,
            founding_partner, start_date, renewal_date, status, created_at, updated_at)
         VALUES ($1, $2, $3, $4, 'growth', 100, 19900, 'INR', false,
                 current_date - 60, current_date + 30, 'active', now(), now())`,
        [ids.subscription, SEEDED_TENANT, ids.account, repA],
      );
      await client.query(
        `INSERT INTO audit_event (id, tenant_id, actor_id, action, object_type, object_id, before, after, at)
         VALUES ($1, $2, $3, 'update', 'subscription', $4, '{"mrr": "15000.00"}', '{"mrr": "19900"}', now())`,
        [newId(), SEEDED_TENANT, repA, ids.subscription],
      );
    });

    // The job's own entry point, the way the scheduler runs it.
    await refresher.refreshAll();
  }, 300_000);

  afterAll(async () => {
    await asSuperuser(async (client) => {
      await client.query(`DELETE FROM opportunity_stage_history WHERE opportunity_id = ANY($1::uuid[])`, [
        [ids.openDeal, ids.wonDeal, ids.lostDeal, ids.otherDeal],
      ]);
      await client.query(`DELETE FROM opportunity WHERE id = ANY($1::uuid[])`, [
        [ids.openDeal, ids.wonDeal, ids.lostDeal, ids.otherDeal],
      ]);
      await client.query(`DELETE FROM subscription WHERE id = $1`, [ids.subscription]);
      await client.query(`DELETE FROM lead WHERE id = ANY($1::uuid[])`, [[ids.breachedLead, ...ids.leads]]);
    });
    await pool.end();
  }, 120_000);

  // --- FR-09.1 dashboards --------------------------------------------------

  it('FR-09.1: the Founder dashboard — pipeline by line, forecast vs quota, win rate', async () => {
    const started = Date.now();
    const board = (await asUser(manager, () =>
      dashboards.dashboard(managerP, 'founder', filters({ ownerId: repA })),
    )) as Record<string, any>;
    expect(Date.now() - started).toBeLessThan(3_000);

    expect(board.pipelineByLine).toEqual([
      { businessLine: 'services', deals: 1, amountBase: 300_000, weightedBase: 135_000 },
    ]);
    expect(board.forecastVsQuota).toMatchObject({
      quota: 1_000_000,
      won: 200_000,
      weightedOpen: 135_000,
      forecast: 335_000,
      attainmentPct: 20,
      forecastPct: 33.5,
    });
    expect(board.winRate).toMatchObject({ won: 1, lost: 1, winRatePct: 50 });
    expect(board.dataAsOf).not.toBeNull();
  });

  it('FR-09.1: the Founder dashboard — top deals and SLA breaches', async () => {
    const board = (await asUser(manager, () =>
      dashboards.dashboard(managerP, 'founder', filters({ ownerId: repA })),
    )) as Record<string, any>;

    expect(board.topDeals.map((d: { id: string }) => d.id)).toEqual([ids.openDeal]);
    expect(board.slaBreaches).toMatchObject({ withSla: 4, breached: 1, met: 1 });
    expect(board.slaBreaches.compliancePct).toBe(50);
    expect(board.slaBreaches.recent.map((l: { id: string }) => l.id)).toContain(ids.breachedLead);
  });

  it('FR-09.1: the Rep dashboard — tasks, my pipeline, activity against target', async () => {
    const board = (await asUser(repA, () =>
      dashboards.dashboard(repAP, 'rep', filters()),
    )) as Record<string, any>;

    expect(board.tasks).toMatchObject({ overdue: 1, dueToday: 1 });
    expect(board.tasks.items).toHaveLength(2);
    expect(board.myPipeline).toEqual([
      expect.objectContaining({ stage: 'Proposal Sent', deals: 1, amountBase: 300_000 }),
    ]);
    expect(board.activityVsTarget).toMatchObject({
      total: 5,
      meetings: 2,
      meetingTarget: 10,
      attainmentPct: 20,
    });
  });

  it('FR-09.1: the CSM dashboard — trial funnel, renewals due, subscription health', async () => {
    const board = (await asUser(manager, () =>
      dashboards.dashboard(managerP, 'csm', filters({ ownerId: repA })),
    )) as Record<string, any>;

    expect(board.trialFunnel.stages.map((s: { key: string }) => s.key)).toContain('trial_demo_booked');
    expect(board.renewalsDue90d.items.map((r: { id: string }) => r.id)).toEqual([ids.subscription]);
    expect(board.renewalsDue90d.mrr).toBe(19_900);
    expect(board.subscriptionHealth).toEqual([
      { status: 'active', subscriptions: 1, mrr: 19_900, atRisk: 0 },
    ]);
  });

  it("FR-09.1: a rep's dashboard never includes another team's deals", async () => {
    const board = (await asUser(repA, () =>
      dashboards.dashboard(repAP, 'founder', filters()),
    )) as Record<string, any>;

    const owners = new Set(board.topDeals.map((d: { ownerId: string }) => d.ownerId));
    expect(owners).toEqual(new Set([repA]));
    expect(board.topDeals.map((d: { id: string }) => d.id)).not.toContain(ids.otherDeal);

    // Asking for the colleague by id returns nothing of theirs.
    const peeking = (await asUser(repA, () =>
      dashboards.dashboard(repAP, 'founder', filters({ ownerId: repB })),
    )) as Record<string, any>;
    expect(peeking.topDeals).toEqual([]);
    expect(peeking.pipelineByLine).toEqual([]);
  });

  // --- FR-09.2 reports -----------------------------------------------------

  const run = (principal: SecurityPrincipal, user: Uuid, key: string, extra = {}) =>
    asUser(user, () => reports.run(principal, key, filters(extra)));

  it('FR-09.2: funnel by source and line of business', async () => {
    const report = await run(managerP, manager, 'lead-funnel', { ownerId: repA });
    expect(report.rows).toEqual([
      expect.objectContaining({
        businessLine: 'services',
        created: 4,
        contacted: 3,
        qualified: 2,
        converted: 1,
        conversionPct: 25,
      }),
    ]);
  });

  it('FR-09.2: stage conversion and velocity', async () => {
    const report = await run(managerP, manager, 'stage-conversion', {
      ownerId: repA,
      pipelineId: PIPELINE.services,
    });
    const discovery = report.rows.find((row) => row.stage === 'Discovery')!;
    expect(discovery).toMatchObject({ advanced: 1, lost: 0, conversionPct: 100, avgDaysInStage: 2 });
    const proposal = report.rows.find((row) => row.stage === 'Proposal Sent')!;
    expect(proposal.entered).toBe(1);
  });

  it('FR-09.2: win/loss by reason and competitor', async () => {
    const report = await run(managerP, manager, 'win-loss', { ownerId: repA });
    expect(report.rows).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ outcome: 'won', deals: 1, amountBase: 200_000, avgCycleDays: 20 }),
        expect.objectContaining({
          outcome: 'lost',
          lossReason: lossReasonLabel,
          competitor: expect.stringMatching(/^Rival /),
          deals: 1,
        }),
      ]),
    );
  });

  it('FR-09.2: activity per rep', async () => {
    const report = await run(managerP, manager, 'activity-per-rep', { ownerId: repA });
    expect(report.rows).toEqual([
      expect.objectContaining({ calls: 3, meetings: 2, total: 5, talkHours: 0.3 }),
    ]);
  });

  it('FR-09.2: SLA compliance', async () => {
    const report = await run(managerP, manager, 'sla-compliance', { ownerId: repA });
    expect(report.rows).toEqual([
      expect.objectContaining({ withSla: 4, met: 1, breached: 1, pending: 2, compliancePct: 50 }),
    ]);
  });

  it('FR-09.2: pipeline coverage against quota', async () => {
    const report = await run(managerP, manager, 'pipeline-coverage', { ownerId: repA });
    // ₹3,00,000 open against the ₹8,00,000 of quota still to close.
    expect(report.rows).toEqual([
      expect.objectContaining({ openPipeline: 300_000, won: 200_000, quota: 1_000_000, coverageRatio: 0.38 }),
    ]);
  });

  it('FR-09.2: MedroWorks trial-to-paid', async () => {
    const report = await run(managerP, manager, 'trial-to-paid', { ownerId: repA });
    expect(report.columns).toContain('conversionPct');
    // Rep A has no MedroWorks deals: an empty report, not an error.
    expect(report.rows).toEqual([]);
  });

  it('FR-09.2: MRR movement counts the month\'s expansion', async () => {
    const report = await run(managerP, manager, 'mrr-movement', { ownerId: repA });
    expect(report.rows).toEqual([
      expect.objectContaining({ expansionMrr: 4_900, endingMrr: 19_900, active: 1 }),
    ]);
  });

  it('FR-09.2: territory performance', async () => {
    const report = await run(managerP, manager, 'territory-performance', { ownerId: repA });
    expect(report.rows).toEqual([
      expect.objectContaining({
        territory: 'India',
        leads: 4,
        converted: 1,
        openPipeline: 300_000,
        won: 1,
        lost: 1,
        winRatePct: 50,
      }),
    ]);
  });

  it('FR-09.2: filters narrow — a date range before today finds nothing', async () => {
    const report = await asUser(manager, () =>
      reports.run(
        managerP,
        'win-loss',
        reportFiltersSchema.parse({ from: '2025-01-01', to: '2025-01-31', ownerId: repA }),
      ),
    );
    expect(report.rows).toEqual([]);
    expect(reportFiltersSchema.safeParse({ from: '2026-02-01', to: '2026-01-01' }).success).toBe(false);
  });

  it('FR-09.2: reports respect the record ACL', async () => {
    const report = await run(repBP, repB, 'win-loss');
    expect(report.rows).toEqual([]);

    const funnel = await run(repBP, repB, 'lead-funnel');
    expect(funnel.rows.reduce((n, row) => n + Number(row.created), 0)).toBe(2);
  });

  it('FR-09.2: an unknown report is a 404, and CSV neutralises formulas', async () => {
    await expect(run(managerP, manager, 'nope')).rejects.toThrow(/Report/);

    const csv = toCsv(['name', 'amount'], [{ name: '=HYPERLINK("x")', amount: 5 }]);
    expect(csv).toBe('name,amount\r\n"\'=HYPERLINK(""x"")",5');
  });
});

/**
 * FR-09.1 "under 3 s", with the plan asserted, at 20,000 open deals and 20,000
 * leads. The read models make the aggregates small; the lists are the queries
 * that could quietly scan their source tables.
 */
describe.runIf(inject('containersAvailable'))('reporting: dashboard performance', () => {
  let pool: ReturnType<typeof createPool>;
  let db: TenantDb;
  let access: AccessService;
  let owner: Uuid;
  let principal: SecurityPrincipal;
  const accountId = newId();
  const ROWS = 20_000;

  beforeAll(async () => {
    pool = createPool({ connectionString: inject('databaseUrl'), role: 'app', runtime: 'web' });
    db = new TenantDb(pool);
    access = new AccessService(db);
    owner = await seedUser({ email: `rpt.perf.${newId().slice(-8)}@medro.test`, roleId: ROLE.salesManager });
    principal = (await asUser(owner, () => access.loadPrincipal(owner, newId())))!;

    await asSuperuser(async (client) => {
      await client.query(
        `INSERT INTO account (id, tenant_id, owner_id, name, type, created_at, updated_at)
         VALUES ($1, $2, $3, 'Rpt Perf Co', 'customer', now(), now())`,
        [accountId, SEEDED_TENANT, owner],
      );
      await client.query(
        `INSERT INTO opportunity
           (id, tenant_id, owner_id, account_id, pipeline_id, stage_id, name, amount, currency,
            amount_base, probability, forecast_category, business_line, status, custom_fields,
            qualification, stage_entered_at, created_at, updated_at)
         SELECT gen_random_uuid(), $1::uuid, $2::uuid, $3::uuid, $4::uuid, $5::uuid,
                'Rpt Perf Deal ' || i, (1000 + i)::numeric, 'INR', (1000 + i)::numeric, 45,
                'pipeline', 'services', 'open', '{}', '{}', now(), now(), now()
           FROM generate_series(1, $6) AS i`,
        [SEEDED_TENANT, owner, accountId, PIPELINE.services, STAGE.servicesProposal, ROWS],
      );
      await client.query(
        `INSERT INTO lead
           (id, tenant_id, owner_id, company, source_id, business_line, status,
            sla_due_at, sla_breached_at, created_at, updated_at)
         SELECT gen_random_uuid(), $1::uuid, $2::uuid, 'Rpt Perf Lead ' || i, $3::uuid,
                'services', 'new', now(), CASE WHEN i % 50 = 0 THEN now() - (i || ' minutes')::interval END,
                now(), now()
           FROM generate_series(1, $4) AS i`,
        [SEEDED_TENANT, owner, INBOUND_WEBSITE, ROWS],
      );
      await client.query('VACUUM ANALYZE opportunity');
      await client.query('VACUUM ANALYZE lead');
    });

    await new ReadModelRefresher(db, new TenantDirectory([SEEDED_TENANT])).refreshAll();
  }, 600_000);

  afterAll(async () => {
    await asSuperuser(async (client) => {
      await client.query(`DELETE FROM opportunity WHERE name LIKE 'Rpt Perf Deal %'`);
      await client.query(`DELETE FROM lead WHERE company LIKE 'Rpt Perf Lead %'`);
    });
    await pool.end();
  }, 600_000);

  const explain = (sql: string, params: unknown[]) =>
    asSuperuser(async (client) => {
      const result = await client.query<{ 'QUERY PLAN': string }>(`EXPLAIN ${sql}`, params);
      return result.rows.map((row) => row['QUERY PLAN']).join('\n');
    });

  it('NFR-01: top deals walks idx_opp_top_open instead of scanning opportunity', async () => {
    const plan = await explain(
      `SELECT o.id FROM opportunity o
        WHERE o.tenant_id = $1::uuid AND o.status = 'open' AND o.deleted_at IS NULL
        ORDER BY o.amount_base DESC NULLS LAST LIMIT 10`,
      [SEEDED_TENANT],
    );
    expect(plan).toContain('idx_opp_top_open');
    expect(plan).not.toMatch(/Seq Scan on opportunity/);
  });

  it('NFR-01: recent SLA breaches use idx_lead_sla_breached', async () => {
    const plan = await explain(
      `SELECT l.id FROM lead l
        WHERE l.tenant_id = $1::uuid AND l.sla_breached_at IS NOT NULL AND l.deleted_at IS NULL
          AND l.sla_breached_at >= current_date - 90
        ORDER BY l.sla_breached_at DESC LIMIT 10`,
      [SEEDED_TENANT],
    );
    expect(plan).toContain('idx_lead_sla_breached');
    expect(plan).not.toMatch(/Seq Scan on lead/);
  });

  it('FR-09.1: every dashboard answers in under 3 s at 20k deals and 20k leads', async () => {
    const range = reportFiltersSchema.parse({});
    for (const role of ['founder', 'rep', 'csm'] as const) {
      const service = new DashboardService(db, access);
      const started = Date.now();
      const board = (await asUser(owner, () => service.dashboard(principal, role, range))) as Record<string, any>;
      const elapsed = Date.now() - started;

      expect(elapsed, `${role} took ${elapsed} ms`).toBeLessThan(3_000);
      expect(board.role).toBe(role);
    }
  });
});
