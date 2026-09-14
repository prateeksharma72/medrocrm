import { Injectable } from '@nestjs/common';
import { TenantDb } from '../../../../shared-kernel/db/tenant-db.js';
import { NotFoundError } from '../../../../shared-kernel/errors/problem.js';
import type { SecurityPrincipal } from '../../../../shared-kernel/security/principal.js';
import { AccessService } from '../../../identity/index.js';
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
 * The standard report suite (FR-09.2). Fixed, not user-built — FR-09.3's
 * builder is cut (CLAUDE.md).
 *
 * Each report is a column list and one query. Every query ANDs in the reader's
 * record ACL on the owner columns of the rows it aggregates, so a report can
 * never total a record its reader could not open.
 */
interface ReportDefinition {
  readonly title: string;
  readonly columns: readonly string[];
  build(p: SqlParams, s: ReportScope, f: ReportFilters): string;
  post?(rows: Array<Record<string, unknown>>): Array<Record<string, unknown>>;
}

const pct = (part: number, whole: number): number | null =>
  whole > 0 ? Math.round((1000 * part) / whole) / 10 : null;

const REPORTS: Record<string, ReportDefinition> = {
  'lead-funnel': {
    title: 'Lead funnel by source, sub-source and line of business',
    columns: ['source', 'subSource', 'businessLine', 'created', 'contacted', 'qualified', 'converted', 'conversionPct'],
    build: (p, s, f) => `
      SELECT coalesce(src.name, '(none)') AS source, coalesce(sub.name, '') AS "subSource",
             coalesce(r.business_line::text, '') AS "businessLine",
             sum(r.created_count)::int AS created, sum(r.contacted_count)::int AS contacted,
             sum(r.qualified_count)::int AS qualified, sum(r.converted_count)::int AS converted
        FROM report_lead_funnel_daily r
        LEFT JOIN lead_source src ON src.id = r.source_id
        LEFT JOIN lead_source sub ON sub.id = r.sub_source_id
       WHERE ${between(p, 'r.day', f)}
         AND ${aclSql(p, s, 'r.owner_id', 'r.owner_team_id')}
         AND ${filterSql(p, f, { owner: 'r.owner_id', territory: 'r.territory_id', source: 'r.source_id', businessLine: 'r.business_line' })}
       GROUP BY 1, 2, 3
       ORDER BY created DESC`,
    post: (rows) =>
      rows.map((row) => ({ ...row, conversionPct: pct(Number(row.converted), Number(row.created)) })),
  },

  'stage-conversion': {
    title: 'Stage conversion and velocity',
    columns: ['pipeline', 'stage', 'entered', 'advanced', 'lost', 'conversionPct', 'avgDaysInStage'],
    build: (p, s, f) => `
      WITH moves AS (
        SELECT h.from_stage_id, h.to_stage_id, h.hours_in_from_stage
          FROM opportunity_stage_history h
          JOIN opportunity o ON o.id = h.opportunity_id
         WHERE h.changed_at >= ${p.add(f.from, 'date')}
           AND h.changed_at < ${p.add(f.to, 'date')} + 1
           AND o.deleted_at IS NULL
           AND ${aclSql(p, s, 'o.owner_id', 'o.owner_team_id')}
           AND ${filterSql(p, f, { owner: 'o.owner_id', pipeline: 'o.pipeline_id', businessLine: 'o.business_line' })}
      )
      SELECT pl.name AS pipeline, st.name AS stage,
             (SELECT count(*) FROM moves m WHERE m.to_stage_id = st.id)::int AS entered,
             (SELECT count(*) FROM moves m JOIN stage t ON t.id = m.to_stage_id
               WHERE m.from_stage_id = st.id AND t.kind <> 'lost' AND t.position > st.position)::int AS advanced,
             (SELECT count(*) FROM moves m JOIN stage t ON t.id = m.to_stage_id
               WHERE m.from_stage_id = st.id AND t.kind = 'lost')::int AS lost,
             (SELECT round(avg(m.hours_in_from_stage) / 24.0, 1) FROM moves m
               WHERE m.from_stage_id = st.id)::float8 AS "avgDaysInStage"
        FROM stage st
        JOIN pipeline pl ON pl.id = st.pipeline_id
       WHERE st.deleted_at IS NULL AND st.kind = 'open'
         AND ${filterSql(p, f, { pipeline: 'pl.id' })}
       ORDER BY pl.position, st.position`,
    post: (rows) =>
      rows.map((row) => ({
        ...row,
        conversionPct: pct(Number(row.advanced), Number(row.advanced) + Number(row.lost)),
      })),
  },

  'win-loss': {
    title: 'Win/loss by reason and competitor',
    columns: ['outcome', 'lossReason', 'competitor', 'deals', 'amountBase', 'avgCycleDays'],
    build: (p, s, f) => `
      SELECT r.status::text AS outcome, coalesce(lr.label, '') AS "lossReason",
             coalesce(c.name, '') AS competitor, sum(r.deal_count)::int AS deals,
             round(sum(r.amount_base), 2)::float8 AS "amountBase",
             CASE WHEN sum(r.deal_count) > 0
                  THEN round(sum(r.cycle_days_total) / sum(r.deal_count), 1)::float8 END AS "avgCycleDays"
        FROM report_pipeline_daily r
        LEFT JOIN picklist_value lr ON lr.id = r.loss_reason_id
        LEFT JOIN competitor c ON c.id = r.competitor_id
       WHERE r.status IN ('won', 'lost')
         AND ${between(p, 'r.day', f)}
         AND ${aclSql(p, s, 'r.owner_id', 'r.owner_team_id')}
         AND ${filterSql(p, f, { owner: 'r.owner_id', pipeline: 'r.pipeline_id', territory: 'r.territory_id', source: 'r.source_id', businessLine: 'r.business_line' })}
       GROUP BY 1, 2, 3
       ORDER BY 1 DESC, deals DESC`,
  },

  'activity-per-rep': {
    title: 'Activity per rep',
    columns: ['rep', 'calls', 'meetings', 'demos', 'emails', 'notes', 'total', 'talkHours'],
    build: (p, s, f) => `
      SELECT u.full_name AS rep, r.user_id AS "userId",
             coalesce(sum(r.activity_count) FILTER (WHERE r.type = 'call'), 0)::int AS calls,
             coalesce(sum(r.activity_count) FILTER (WHERE r.type = 'meeting'), 0)::int AS meetings,
             coalesce(sum(r.activity_count) FILTER (WHERE r.type = 'demo'), 0)::int AS demos,
             coalesce(sum(r.activity_count) FILTER (WHERE r.type = 'email'), 0)::int AS emails,
             coalesce(sum(r.activity_count) FILTER (WHERE r.type = 'note'), 0)::int AS notes,
             sum(r.activity_count)::int AS total,
             round(coalesce(sum(r.duration_seconds) FILTER (WHERE r.type = 'call'), 0) / 3600.0, 1)::float8 AS "talkHours"
        FROM report_activity_daily r
        JOIN app_user u ON u.id = r.user_id
       WHERE ${between(p, 'r.day', f)}
         AND ${aclSql(p, s, 'r.user_id', 'r.team_id')}
         AND ${filterSql(p, f, { owner: 'r.user_id' })}
       GROUP BY u.full_name, r.user_id
       ORDER BY total DESC`,
  },

  'sla-compliance': {
    title: 'First-response SLA compliance',
    columns: ['owner', 'withSla', 'met', 'breached', 'pending', 'compliancePct', 'avgFirstTouchMinutes'],
    build: (p, s, f) => `
      SELECT coalesce(u.full_name, 'Unassigned') AS owner,
             sum(r.with_sla)::int AS "withSla", sum(r.met)::int AS met,
             sum(r.breached)::int AS breached, sum(r.pending)::int AS pending,
             CASE WHEN sum(r.first_touch_count) > 0
                  THEN round(sum(r.first_touch_minutes_total) / sum(r.first_touch_count), 1)::float8
             END AS "avgFirstTouchMinutes"
        FROM report_sla_daily r
        LEFT JOIN app_user u ON u.id = r.owner_id
       WHERE ${between(p, 'r.day', f)}
         AND ${aclSql(p, s, 'r.owner_id', 'r.owner_team_id')}
         AND ${filterSql(p, f, { owner: 'r.owner_id', territory: 'r.territory_id', source: 'r.source_id' })}
       GROUP BY 1
       ORDER BY breached DESC`,
    post: (rows) =>
      rows.map((row) => ({
        ...row,
        compliancePct: pct(Number(row.met), Number(row.met) + Number(row.breached)),
      })),
  },

  'pipeline-coverage': {
    title: 'Pipeline coverage against quota',
    columns: ['owner', 'openPipeline', 'weighted', 'won', 'quota', 'coverageRatio'],
    build: (p, s, f) => `
      WITH owners AS (
        SELECT r.owner_id,
               sum(r.amount_base) FILTER (WHERE r.status = 'open') AS open_amount,
               sum(r.weighted_base) FILTER (WHERE r.status = 'open') AS weighted,
               sum(r.amount_base) FILTER (WHERE r.status = 'won') AS won
          FROM report_pipeline_daily r
         WHERE r.status IN ('open', 'won') AND r.owner_id IS NOT NULL
           AND ${between(p, 'r.day', f)}
           AND ${aclSql(p, s, 'r.owner_id', 'r.owner_team_id')}
           AND ${filterSql(p, f, { owner: 'r.owner_id', pipeline: 'r.pipeline_id', territory: 'r.territory_id', businessLine: 'r.business_line' })}
         GROUP BY r.owner_id
      ), quotas AS (
        SELECT q.user_id AS owner_id, sum(q.target_amount_base) AS quota
          FROM quota q
         WHERE q.metric = 'revenue' AND q.user_id IS NOT NULL
           AND q.period_start <= ${p.add(f.to, 'date')}
           AND q.period_end >= ${p.add(f.from, 'date')}
         GROUP BY q.user_id
      )
      SELECT coalesce(u.full_name, '') AS owner,
             round(coalesce(o.open_amount, 0), 2)::float8 AS "openPipeline",
             round(coalesce(o.weighted, 0), 2)::float8 AS weighted,
             round(coalesce(o.won, 0), 2)::float8 AS won,
             round(coalesce(qt.quota, 0), 2)::float8 AS quota
        FROM owners o
        LEFT JOIN quotas qt ON qt.owner_id = o.owner_id
        LEFT JOIN app_user u ON u.id = o.owner_id
       ORDER BY "openPipeline" DESC`,
    // Coverage is open pipeline over the quota still to close. "3x coverage"
    // against the whole quota overstates it for a rep who has already won half.
    post: (rows) =>
      rows.map((row) => {
        const remaining = Number(row.quota) - Number(row.won);
        return {
          ...row,
          coverageRatio:
            remaining > 0 ? Math.round((100 * Number(row.openPipeline)) / remaining) / 100 : null,
        };
      }),
  },

  'trial-to-paid': {
    title: 'MedroWorks trial-to-paid',
    columns: ['month', 'paid', 'lost', 'conversionPct', 'wonAmountBase'],
    build: (p, s, f) => `
      SELECT to_char(date_trunc('month', r.day), 'YYYY-MM') AS month,
             coalesce(sum(r.deal_count) FILTER (WHERE r.status = 'won'), 0)::int AS paid,
             coalesce(sum(r.deal_count) FILTER (WHERE r.status = 'lost'), 0)::int AS lost,
             round(coalesce(sum(r.amount_base) FILTER (WHERE r.status = 'won'), 0), 2)::float8 AS "wonAmountBase"
        FROM report_pipeline_daily r
        JOIN pipeline pl ON pl.id = r.pipeline_id AND pl.key = 'medroworks'
       WHERE r.status IN ('won', 'lost')
         AND ${between(p, 'r.day', f)}
         AND ${aclSql(p, s, 'r.owner_id', 'r.owner_team_id')}
         AND ${filterSql(p, f, { owner: 'r.owner_id', territory: 'r.territory_id' })}
       GROUP BY 1
       ORDER BY 1`,
    post: (rows) =>
      rows.map((row) => ({
        ...row,
        conversionPct: pct(Number(row.paid), Number(row.paid) + Number(row.lost)),
      })),
  },

  'mrr-movement': {
    title: 'MRR movement',
    columns: ['month', 'newMrr', 'expansionMrr', 'contractionMrr', 'churnedMrr', 'netNewMrr', 'endingMrr', 'active', 'trials'],
    build: (p, s, f) => `
      SELECT to_char(r.month, 'YYYY-MM') AS month,
             round(sum(r.new_mrr), 2)::float8 AS "newMrr",
             round(sum(r.expansion_mrr), 2)::float8 AS "expansionMrr",
             round(sum(r.contraction_mrr), 2)::float8 AS "contractionMrr",
             round(sum(r.churned_mrr), 2)::float8 AS "churnedMrr",
             round(sum(r.new_mrr + r.expansion_mrr - r.contraction_mrr - r.churned_mrr), 2)::float8 AS "netNewMrr",
             round(sum(r.ending_mrr), 2)::float8 AS "endingMrr",
             sum(r.active_count)::int AS active, sum(r.trial_count)::int AS trials
        FROM report_mrr_monthly r
       WHERE r.month BETWEEN date_trunc('month', ${p.add(f.from, 'date')})::date AND ${p.add(f.to, 'date')}
         AND ${aclSql(p, s, 'r.owner_id', 'r.owner_team_id')}
         AND ${filterSql(p, f, { owner: 'r.owner_id' })}
       GROUP BY r.month
       ORDER BY r.month`,
  },

  'territory-performance': {
    title: 'Territory performance',
    columns: ['territory', 'leads', 'converted', 'openPipeline', 'weighted', 'won', 'lost', 'winRatePct', 'wonAmountBase'],
    build: (p, s, f) => `
      WITH deals AS (
        SELECT r.territory_id,
               sum(r.amount_base) FILTER (WHERE r.status = 'open') AS open_amount,
               sum(r.weighted_base) FILTER (WHERE r.status = 'open') AS weighted,
               sum(r.deal_count) FILTER (WHERE r.status = 'won') AS won,
               sum(r.deal_count) FILTER (WHERE r.status = 'lost') AS lost,
               sum(r.amount_base) FILTER (WHERE r.status = 'won') AS won_amount
          FROM report_pipeline_daily r
         WHERE (r.status = 'open' OR ${between(p, 'r.day', f)})
           AND ${aclSql(p, s, 'r.owner_id', 'r.owner_team_id')}
           AND ${filterSql(p, f, { owner: 'r.owner_id', pipeline: 'r.pipeline_id', businessLine: 'r.business_line' })}
         GROUP BY r.territory_id
      ), leads AS (
        SELECT r.territory_id, sum(r.created_count) AS created, sum(r.converted_count) AS converted
          FROM report_lead_funnel_daily r
         WHERE ${between(p, 'r.day', f)}
           AND ${aclSql(p, s, 'r.owner_id', 'r.owner_team_id')}
           AND ${filterSql(p, f, { owner: 'r.owner_id', source: 'r.source_id', businessLine: 'r.business_line' })}
         GROUP BY r.territory_id
      ), keys AS (
        SELECT territory_id FROM deals UNION SELECT territory_id FROM leads
      )
      SELECT coalesce(t.name, 'Unassigned') AS territory,
             coalesce(l.created, 0)::int AS leads, coalesce(l.converted, 0)::int AS converted,
             round(coalesce(d.open_amount, 0), 2)::float8 AS "openPipeline",
             round(coalesce(d.weighted, 0), 2)::float8 AS weighted,
             coalesce(d.won, 0)::int AS won, coalesce(d.lost, 0)::int AS lost,
             round(coalesce(d.won_amount, 0), 2)::float8 AS "wonAmountBase"
        FROM keys k
        LEFT JOIN deals d ON d.territory_id IS NOT DISTINCT FROM k.territory_id
        LEFT JOIN leads l ON l.territory_id IS NOT DISTINCT FROM k.territory_id
        LEFT JOIN territory t ON t.id = k.territory_id
       WHERE ${filterSql(p, f, { territory: 'k.territory_id' })}
       ORDER BY "openPipeline" DESC`,
    post: (rows) =>
      rows.map((row) => ({
        ...row,
        winRatePct: pct(Number(row.won), Number(row.won) + Number(row.lost)),
      })),
  },
};

export interface ReportResult {
  readonly key: string;
  readonly title: string;
  readonly filters: ReportFilters;
  readonly columns: readonly string[];
  readonly rows: Array<Record<string, unknown>>;
}

@Injectable()
export class ReportService {
  constructor(
    private readonly db: TenantDb,
    private readonly access: AccessService,
  ) {}

  catalogue(principal: SecurityPrincipal): Array<{ key: string; title: string }> {
    this.access.requirePermission(principal, 'report.read');
    return Object.entries(REPORTS).map(([key, definition]) => ({ key, title: definition.title }));
  }

  has(key: string): boolean {
    return Object.hasOwn(REPORTS, key);
  }

  async run(
    principal: SecurityPrincipal,
    key: string,
    filters: ReportFilters,
  ): Promise<ReportResult> {
    const scope = reportScope(this.access.requirePermission(principal, 'report.read'), principal);
    const definition = Object.hasOwn(REPORTS, key) ? REPORTS[key] : undefined;
    if (!definition) throw new NotFoundError('Report', key);

    const params = new SqlParams();
    const sql = definition.build(params, scope, filters);
    const result = await this.db.read(`report.${key}`, async ({ client }) =>
      client.query<Record<string, unknown>>(sql, params.values),
    );

    const rows = definition.post ? definition.post(result.rows) : result.rows;
    return { key, title: definition.title, filters, columns: definition.columns, rows };
  }
}
