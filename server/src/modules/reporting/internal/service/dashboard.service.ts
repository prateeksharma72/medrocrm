import { Injectable } from '@nestjs/common';
import type { PoolClient } from 'pg';
import { TenantDb } from '../../../../shared-kernel/db/tenant-db.js';
import type { SecurityPrincipal } from '../../../../shared-kernel/security/principal.js';
import { AccessService } from '../../../identity/index.js';
import type { DashboardRole } from '../../dto/reporting.dto.js';
import {
  aclSql,
  between,
  filterSql,
  reportScope,
  SqlParams,
  type ReportFilters,
  type ReportScope,
} from './report-sql.js';

/**
 * Role dashboards (FR-09.1): Founder, Rep, CSM. Marketing is not built — its
 * widgets are attribution, which the MVP cut.
 *
 * Aggregates read the read models; the few lists (top deals, recent breaches,
 * tasks, renewals) read their source tables through indexes that stop after a
 * handful of rows. Every query in one read transaction, so the widgets on a
 * dashboard agree with each other.
 */
type Query = <T extends Record<string, unknown>>(build: (p: SqlParams) => string) => Promise<T[]>;

const PIPELINE_FILTERS = {
  owner: 'r.owner_id',
  pipeline: 'r.pipeline_id',
  territory: 'r.territory_id',
  businessLine: 'r.business_line',
} as const;

@Injectable()
export class DashboardService {
  constructor(
    private readonly db: TenantDb,
    private readonly access: AccessService,
  ) {}

  async dashboard(
    principal: SecurityPrincipal,
    role: DashboardRole,
    filters: ReportFilters,
  ): Promise<Record<string, unknown>> {
    const scope = reportScope(this.access.requirePermission(principal, 'report.read'), principal);

    return this.db.read(`dashboard.${role}`, async ({ client }) => {
      const query = runner(client);
      const widgets =
        role === 'founder'
          ? await this.founder(query, scope, filters)
          : role === 'rep'
            ? await this.rep(query, scope, filters, principal)
            : await this.csm(query, scope, filters);

      const [freshness] = await query<{ refreshedAt: Date | null }>(
        () => `SELECT min(refreshed_at) AS "refreshedAt" FROM report_refresh`,
      );

      return {
        role,
        filters,
        dataAsOf: freshness?.refreshedAt ?? null,
        ...widgets,
      };
    });
  }

  private async founder(query: Query, s: ReportScope, f: ReportFilters) {
    const pipelineByLine = await query((p) => `
      SELECT r.business_line::text AS "businessLine",
             sum(r.deal_count)::int AS deals,
             round(sum(r.amount_base), 2)::float8 AS "amountBase",
             round(sum(r.weighted_base), 2)::float8 AS "weightedBase"
        FROM report_pipeline_daily r
       WHERE r.status = 'open'
         AND ${aclSql(p, s, 'r.owner_id', 'r.owner_team_id')}
         AND ${filterSql(p, f, PIPELINE_FILTERS)}
       GROUP BY r.business_line
       ORDER BY 1`);

    const [forecast] = await query<{
      periodStart: string;
      periodEnd: string;
      quota: number;
      won: number;
      weightedOpen: number;
    }>((p) => {
      const to = p.add(f.to, 'date');
      return `
      WITH bounds AS (
        SELECT date_trunc('quarter', ${to})::date AS qs,
               (date_trunc('quarter', ${to}) + interval '3 months' - interval '1 day')::date AS qe
      )
      SELECT b.qs::text AS "periodStart", b.qe::text AS "periodEnd",
             coalesce((SELECT sum(r.weighted_base) FROM report_pipeline_daily r
                        WHERE r.status = 'open' AND r.day BETWEEN b.qs AND b.qe
                          AND ${aclSql(p, s, 'r.owner_id', 'r.owner_team_id')}
                          AND ${filterSql(p, f, PIPELINE_FILTERS)}), 0)::float8 AS "weightedOpen",
             coalesce((SELECT sum(r.amount_base) FROM report_pipeline_daily r
                        WHERE r.status = 'won' AND r.day BETWEEN b.qs AND b.qe
                          AND ${aclSql(p, s, 'r.owner_id', 'r.owner_team_id')}
                          AND ${filterSql(p, f, PIPELINE_FILTERS)}), 0)::float8 AS won,
             coalesce((SELECT sum(q.target_amount_base) FROM quota q
                        WHERE q.metric = 'revenue' AND q.user_id IS NOT NULL
                          AND q.period_start <= b.qe AND q.period_end >= b.qs
                          AND ${quotaAclSql(p, s)}
                          AND ${filterSql(p, f, { owner: 'q.user_id' })}), 0)::float8 AS quota
        FROM bounds b`;
    });

    const [wins] = await query<{ won: number; lost: number; wonAmountBase: number }>((p) => `
      SELECT coalesce(sum(r.deal_count) FILTER (WHERE r.status = 'won'), 0)::int AS won,
             coalesce(sum(r.deal_count) FILTER (WHERE r.status = 'lost'), 0)::int AS lost,
             round(coalesce(sum(r.amount_base) FILTER (WHERE r.status = 'won'), 0), 2)::float8 AS "wonAmountBase"
        FROM report_pipeline_daily r
       WHERE r.status IN ('won', 'lost')
         AND ${between(p, 'r.day', f)}
         AND ${aclSql(p, s, 'r.owner_id', 'r.owner_team_id')}
         AND ${filterSql(p, f, PIPELINE_FILTERS)}`);

    const topDeals = await query((p) => `
      SELECT o.id, o.name, a.name AS account, st.name AS stage, o.owner_id AS "ownerId",
             u.full_name AS owner, o.amount_base::float8 AS "amountBase", o.probability,
             o.expected_close::text AS "expectedClose", o.business_line::text AS "businessLine"
        FROM opportunity o
        JOIN account a ON a.id = o.account_id
        JOIN stage st ON st.id = o.stage_id
        LEFT JOIN app_user u ON u.id = o.owner_id
       WHERE o.tenant_id = current_setting('app.tenant_id')::uuid
         AND o.status = 'open' AND o.deleted_at IS NULL
         AND ${aclSql(p, s, 'o.owner_id', 'o.owner_team_id')}
         AND ${filterSql(p, f, {
           owner: 'o.owner_id',
           pipeline: 'o.pipeline_id',
           territory: 'a.territory_id',
           businessLine: 'o.business_line',
         })}
       ORDER BY o.amount_base DESC NULLS LAST
       LIMIT 10`);

    const [sla] = await query<Record<string, number | null>>((p) => `
      SELECT coalesce(sum(r.with_sla), 0)::int AS "withSla",
             coalesce(sum(r.met), 0)::int AS met,
             coalesce(sum(r.breached), 0)::int AS breached,
             coalesce(sum(r.pending), 0)::int AS pending,
             CASE WHEN sum(r.first_touch_count) > 0
                  THEN round(sum(r.first_touch_minutes_total) / sum(r.first_touch_count), 1)::float8
             END AS "avgFirstTouchMinutes"
        FROM report_sla_daily r
       WHERE ${between(p, 'r.day', f)}
         AND ${aclSql(p, s, 'r.owner_id', 'r.owner_team_id')}
         AND ${filterSql(p, f, { owner: 'r.owner_id', territory: 'r.territory_id', source: 'r.source_id' })}`);

    const recentBreaches = await query((p) => `
      SELECT l.id, coalesce(l.company, trim(concat_ws(' ', l.first_name, l.last_name))) AS name,
             l.owner_id AS "ownerId", l.sla_breached_at AS "breachedAt"
        FROM lead l
       WHERE l.tenant_id = current_setting('app.tenant_id')::uuid
         AND l.sla_breached_at IS NOT NULL AND l.deleted_at IS NULL
         AND l.sla_breached_at >= ${p.add(f.from, 'date')}
         AND l.sla_breached_at < ${p.add(f.to, 'date')} + 1
         AND ${aclSql(p, s, 'l.owner_id', 'l.owner_team_id')}
         AND ${filterSql(p, f, { owner: 'l.owner_id', territory: 'l.territory_id', source: 'l.source_id' })}
       ORDER BY l.sla_breached_at DESC
       LIMIT 10`);

    const quota = forecast?.quota ?? 0;
    const won = forecast?.won ?? 0;
    const weightedOpen = forecast?.weightedOpen ?? 0;
    const decided = (wins?.won ?? 0) + (wins?.lost ?? 0);
    const breached = Number(sla?.breached ?? 0);
    const met = Number(sla?.met ?? 0);

    return {
      pipelineByLine,
      forecastVsQuota: {
        periodStart: forecast?.periodStart ?? null,
        periodEnd: forecast?.periodEnd ?? null,
        quota,
        won,
        weightedOpen,
        forecast: round2(won + weightedOpen),
        attainmentPct: quota > 0 ? round1((100 * won) / quota) : null,
        forecastPct: quota > 0 ? round1((100 * (won + weightedOpen)) / quota) : null,
      },
      winRate: {
        won: wins?.won ?? 0,
        lost: wins?.lost ?? 0,
        wonAmountBase: wins?.wonAmountBase ?? 0,
        winRatePct: decided > 0 ? round1((100 * (wins?.won ?? 0)) / decided) : null,
      },
      topDeals,
      slaBreaches: {
        ...sla,
        compliancePct: met + breached > 0 ? round1((100 * met) / (met + breached)) : null,
        recent: recentBreaches,
      },
    };
  }

  private async rep(
    query: Query,
    s: ReportScope,
    f: ReportFilters,
    principal: SecurityPrincipal,
  ) {
    // "My" dashboard. A manager may look at a rep's by passing ownerId; the ACL
    // still applies, so a rep passing a colleague's id sees nothing of theirs.
    const who = f.ownerId ?? principal.userId;

    const [tasks] = await query<Record<string, number>>((p) => `
      SELECT count(*) FILTER (WHERE t.due_at < now())::int AS overdue,
             count(*) FILTER (WHERE t.due_at >= now()
                                AND t.due_at < date_trunc('day', now()) + interval '1 day')::int AS "dueToday",
             count(*) FILTER (WHERE t.due_at >= date_trunc('day', now()) + interval '1 day'
                                AND t.due_at < date_trunc('day', now()) + interval '8 days')::int AS "dueNext7Days"
        FROM task t
       WHERE t.tenant_id = current_setting('app.tenant_id')::uuid
         AND t.assignee_id = ${p.add(who, 'uuid')}
         AND t.status IN ('open', 'in_progress') AND t.deleted_at IS NULL
         AND ${aclSql(p, s, 't.assignee_id', 't.assignee_team_id')}`);

    const dueTasks = await query((p) => `
      SELECT t.id, t.title, t.priority, t.due_at AS "dueAt", t.related_type::text AS "relatedType",
             t.related_id AS "relatedId", t.due_at < now() AS overdue
        FROM task t
       WHERE t.tenant_id = current_setting('app.tenant_id')::uuid
         AND t.assignee_id = ${p.add(who, 'uuid')}
         AND t.status IN ('open', 'in_progress') AND t.deleted_at IS NULL
         AND t.due_at < date_trunc('day', now()) + interval '1 day'
         AND ${aclSql(p, s, 't.assignee_id', 't.assignee_team_id')}
       ORDER BY t.due_at
       LIMIT 10`);

    const myPipeline = await query((p) => `
      SELECT pl.name AS pipeline, st.name AS stage, st.position,
             sum(r.deal_count)::int AS deals,
             round(sum(r.amount_base), 2)::float8 AS "amountBase",
             round(sum(r.weighted_base), 2)::float8 AS "weightedBase"
        FROM report_pipeline_daily r
        JOIN stage st ON st.id = r.stage_id
        JOIN pipeline pl ON pl.id = r.pipeline_id
       WHERE r.status = 'open'
         AND r.owner_id = ${p.add(who, 'uuid')}
         AND ${aclSql(p, s, 'r.owner_id', 'r.owner_team_id')}
         AND ${filterSql(p, f, { pipeline: 'r.pipeline_id', territory: 'r.territory_id', businessLine: 'r.business_line' })}
       GROUP BY pl.name, pl.position, st.name, st.position
       ORDER BY pl.position, st.position`);

    const activity = await query<{ type: string; count: number }>((p) => `
      SELECT r.type::text AS type, sum(r.activity_count)::int AS count
        FROM report_activity_daily r
       WHERE r.user_id = ${p.add(who, 'uuid')}
         AND ${between(p, 'r.day', f)}
         AND ${aclSql(p, s, 'r.user_id', 'r.team_id')}
       GROUP BY r.type
       ORDER BY 2 DESC`);

    // FR-09.5's meetings quota is the activity target.
    const [target] = await query<{ target: number }>((p) => `
      SELECT coalesce(sum(q.target_amount_base), 0)::float8 AS target
        FROM quota q
       WHERE q.metric = 'meetings'
         AND q.user_id = ${p.add(who, 'uuid')}
         AND q.period_start <= ${p.add(f.to, 'date')}
         AND q.period_end >= ${p.add(f.from, 'date')}
         AND ${quotaAclSql(p, s)}`);

    const meetings = activity
      .filter((row) => row.type === 'meeting' || row.type === 'demo')
      .reduce((sum, row) => sum + row.count, 0);
    const meetingTarget = target?.target ?? 0;

    return {
      userId: who,
      tasks: { ...tasks, items: dueTasks },
      myPipeline,
      activityVsTarget: {
        byType: activity,
        total: activity.reduce((sum, row) => sum + row.count, 0),
        meetings,
        meetingTarget,
        attainmentPct: meetingTarget > 0 ? round1((100 * meetings) / meetingTarget) : null,
      },
    };
  }

  private async csm(query: Query, s: ReportScope, f: ReportFilters) {
    const trialFunnel = await query<{ key: string; stage: string; deals: number; kind: string }>(
      (p) => `
      SELECT st.key, st.name AS stage, st.kind,
             coalesce(sum(r.deal_count), 0)::int AS deals,
             round(coalesce(sum(r.amount_base), 0), 2)::float8 AS "amountBase"
        FROM stage st
        JOIN pipeline pl ON pl.id = st.pipeline_id AND pl.key = 'medroworks'
        LEFT JOIN report_pipeline_daily r
          ON r.stage_id = st.id
         AND (r.status = 'open' OR ${between(p, 'r.day', f)})
         AND ${aclSql(p, s, 'r.owner_id', 'r.owner_team_id')}
         AND ${filterSql(p, f, { owner: 'r.owner_id', territory: 'r.territory_id' })}
       WHERE st.deleted_at IS NULL
       GROUP BY st.key, st.name, st.kind, st.position
       ORDER BY st.position`,
    );

    const renewals = await query((p) => `
      SELECT sub.id, sub.account_id AS "accountId", a.name AS account, sub.plan,
             sub.mrr::float8 AS mrr, sub.currency, sub.renewal_date::text AS "renewalDate",
             sub.status, a.health_score AS "healthScore"
        FROM subscription sub
        JOIN account a ON a.id = sub.account_id
       WHERE sub.tenant_id = current_setting('app.tenant_id')::uuid
         AND sub.deleted_at IS NULL AND sub.status <> 'churned'
         AND sub.renewal_date BETWEEN current_date AND current_date + 90
         AND ${aclSql(p, s, 'sub.owner_id', 'a.owner_team_id')}
         AND ${filterSql(p, f, { owner: 'sub.owner_id', territory: 'a.territory_id' })}
       ORDER BY sub.renewal_date
       LIMIT 50`);

    const health = await query<{ status: string; subscriptions: number; mrr: number; atRisk: number }>(
      (p) => `
      SELECT sub.status, count(*)::int AS subscriptions,
             round(coalesce(sum(sub.mrr), 0), 2)::float8 AS mrr,
             count(*) FILTER (WHERE a.health_score < 50)::int AS "atRisk"
        FROM subscription sub
        JOIN account a ON a.id = sub.account_id
       WHERE sub.deleted_at IS NULL
         AND ${aclSql(p, s, 'sub.owner_id', 'a.owner_team_id')}
         AND ${filterSql(p, f, { owner: 'sub.owner_id', territory: 'a.territory_id' })}
       GROUP BY sub.status
       ORDER BY sub.status`,
    );

    const won = trialFunnel.filter((row) => row.kind === 'won').reduce((n, r) => n + r.deals, 0);
    const lost = trialFunnel.filter((row) => row.kind === 'lost').reduce((n, r) => n + r.deals, 0);

    return {
      trialFunnel: {
        stages: trialFunnel,
        paid: won,
        lost,
        trialToPaidPct: won + lost > 0 ? round1((100 * won) / (won + lost)) : null,
      },
      renewalsDue90d: {
        count: renewals.length,
        mrr: round2(renewals.reduce((sum, row) => sum + Number(row.mrr ?? 0), 0)),
        items: renewals,
      },
      subscriptionHealth: health,
    };
  }
}

function runner(client: PoolClient): Query {
  return async <T extends Record<string, unknown>>(build: (p: SqlParams) => string) => {
    const params = new SqlParams();
    const sql = build(params);
    const result = await client.query<T>(sql, params.values);
    return result.rows;
  };
}

/** Quotas carry a user, not an owner/team pair, so team scope joins the user. */
function quotaAclSql(p: SqlParams, s: ReportScope): string {
  if (s.ownerOnly) return `q.user_id = ${p.add(s.ownerOnly, 'uuid')}`;
  if (s.team) {
    return `(q.user_id = ${p.add(s.self, 'uuid')}
             OR q.user_id IN (SELECT id FROM app_user WHERE team_id = ${p.add(s.team, 'uuid')}))`;
  }
  return 'true';
}

function round1(value: number): number {
  return Math.round(value * 10) / 10;
}

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}
