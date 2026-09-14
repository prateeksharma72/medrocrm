import { Inject, Injectable } from '@nestjs/common';
import { TenantDb } from '../../../../shared-kernel/db/tenant-db.js';
import { newId } from '../../../../shared-kernel/ids/uuidv7.js';
import {
  TenantDirectory,
  TENANT_DIRECTORY,
} from '../../../../shared-kernel/tenant/tenant-directory.js';
import { runAsSystem } from '../../../../shared-kernel/tenant/tenant-context.js';

/**
 * Rebuilds the reporting read models (FR-09.1, FR-09.2).
 *
 * Per tenant, inside that tenant's scope, one transaction per tenant. See the
 * migration for why these are RLS tables and not materialised views.
 *
 * Every statement runs as `crm_app` under RLS, so a rebuild can only ever read
 * and write the tenant it is scoped to — the refresh cannot leak by
 * construction, not by care.
 */
export const READ_MODELS = [
  'lead_funnel_daily',
  'pipeline_daily',
  'activity_daily',
  'mrr_monthly',
  'sla_daily',
] as const;
export type ReadModel = (typeof READ_MODELS)[number];

const TENANT = `current_setting('app.tenant_id')::uuid`;

const REBUILD: Record<ReadModel, string> = {
  lead_funnel_daily: `
    INSERT INTO report_lead_funnel_daily
      (tenant_id, day, business_line, source_id, sub_source_id, owner_id,
       owner_team_id, territory_id, created_count, contacted_count,
       qualified_count, converted_count, unqualified_count, nurture_count)
    SELECT ${TENANT}, (l.created_at AT TIME ZONE 'UTC')::date, l.business_line,
           l.source_id, l.sub_source_id, l.owner_id, l.owner_team_id, l.territory_id,
           count(*),
           count(*) FILTER (WHERE l.sla_first_touch_at IS NOT NULL
                               OR l.status IN ('contacted', 'working', 'qualified', 'converted')),
           count(*) FILTER (WHERE l.status IN ('qualified', 'converted')),
           count(*) FILTER (WHERE l.status = 'converted'),
           count(*) FILTER (WHERE l.status = 'unqualified'),
           count(*) FILTER (WHERE l.status = 'nurture')
      FROM lead l
     WHERE l.deleted_at IS NULL AND l.merged_into_id IS NULL
     GROUP BY 2, 3, 4, 5, 6, 7, 8`,

  pipeline_daily: `
    INSERT INTO report_pipeline_daily
      (tenant_id, status, day, pipeline_id, stage_id, business_line, owner_id,
       owner_team_id, territory_id, loss_reason_id, competitor_id, source_id,
       deal_count, amount_base, weighted_base, cycle_days_total)
    SELECT ${TENANT}, o.status,
           CASE o.status
             WHEN 'open' THEN o.expected_close
             WHEN 'won'  THEN (o.won_at AT TIME ZONE 'UTC')::date
             ELSE (o.lost_at AT TIME ZONE 'UTC')::date
           END,
           o.pipeline_id, o.stage_id, o.business_line, o.owner_id, o.owner_team_id,
           a.territory_id, o.loss_reason_id, o.competitor_id, o.source_id,
           count(*),
           coalesce(sum(o.amount_base), 0),
           coalesce(sum(o.amount_base * o.probability / 100.0), 0),
           coalesce(sum(extract(epoch FROM (coalesce(o.won_at, o.lost_at) - o.created_at)) / 86400.0)
                      FILTER (WHERE o.status <> 'open'), 0)
      FROM opportunity o
      LEFT JOIN account a ON a.id = o.account_id
     WHERE o.deleted_at IS NULL
     GROUP BY 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12`,

  // Thirteen months: a year-on-year comparison, and a bounded rebuild on a
  // table that grows by hundreds of thousands of rows.
  activity_daily: `
    INSERT INTO report_activity_daily
      (tenant_id, day, user_id, team_id, type, activity_count, duration_seconds)
    SELECT ${TENANT}, (ac.occurred_at AT TIME ZONE 'UTC')::date, ac.user_id, u.team_id,
           ac.type, count(*), coalesce(sum(ac.duration_seconds), 0)
      FROM activity ac
      LEFT JOIN app_user u ON u.id = ac.user_id
     WHERE ac.is_system = false
       AND ac.deleted_at IS NULL
       AND ac.user_id IS NOT NULL
       AND ac.occurred_at >= date_trunc('month', now()) - interval '13 months'
     GROUP BY 2, 3, 4, 5`,

  // Ending MRR uses each subscription's CURRENT rate for past months: the
  // subscription row keeps no history, and the audit diffs that do are counted
  // as expansion and contraction in the month they happened.
  mrr_monthly: `
    WITH months AS (
      SELECT generate_series(date_trunc('month', now()) - interval '23 months',
                             date_trunc('month', now()), interval '1 month')::date AS month
    ), changes AS (
      SELECT e.object_id, date_trunc('month', e.at)::date AS month,
             (e.after->>'mrr')::numeric - (e.before->>'mrr')::numeric AS delta
        FROM audit_event e
       WHERE e.object_type = 'subscription'
         AND e.action = 'update'
         AND e.before ? 'mrr' AND e.after ? 'mrr'
         AND e.at >= date_trunc('month', now()) - interval '23 months'
    )
    INSERT INTO report_mrr_monthly
      (tenant_id, month, plan, owner_id, owner_team_id, new_mrr, expansion_mrr,
       contraction_mrr, churned_mrr, ending_mrr, active_count, trial_count, churned_count)
    SELECT ${TENANT}, m.month, s.plan, s.owner_id, u.team_id,
           coalesce(sum(s.mrr) FILTER (WHERE s.status <> 'trial'
                                        AND date_trunc('month', s.start_date)::date = m.month), 0),
           coalesce(sum(ch.expansion), 0),
           coalesce(sum(ch.contraction), 0),
           coalesce(sum(s.mrr) FILTER (WHERE s.status = 'churned'
                                        AND date_trunc('month', s.updated_at)::date = m.month), 0),
           coalesce(sum(s.mrr) FILTER (WHERE s.status IN ('active', 'past_due')
                                        OR (s.status = 'churned'
                                            AND s.updated_at >= m.month + interval '1 month')), 0),
           count(*) FILTER (WHERE s.status IN ('active', 'past_due')
                               OR (s.status = 'churned' AND s.updated_at >= m.month + interval '1 month')),
           count(*) FILTER (WHERE s.status = 'trial'),
           count(*) FILTER (WHERE s.status = 'churned'
                               AND date_trunc('month', s.updated_at)::date = m.month)
      FROM months m
      JOIN subscription s
        ON s.deleted_at IS NULL AND s.start_date < m.month + interval '1 month'
      LEFT JOIN app_user u ON u.id = s.owner_id
      LEFT JOIN LATERAL (
        SELECT coalesce(sum(c.delta) FILTER (WHERE c.delta > 0), 0) AS expansion,
               coalesce(-sum(c.delta) FILTER (WHERE c.delta < 0), 0) AS contraction
          FROM changes c
         WHERE c.object_id = s.id AND c.month = m.month
      ) ch ON true
     GROUP BY m.month, s.plan, s.owner_id, u.team_id`,

  sla_daily: `
    INSERT INTO report_sla_daily
      (tenant_id, day, owner_id, owner_team_id, source_id, territory_id, with_sla,
       met, breached, pending, first_touch_minutes_total, first_touch_count)
    SELECT ${TENANT}, (l.created_at AT TIME ZONE 'UTC')::date, l.owner_id,
           l.owner_team_id, l.source_id, l.territory_id,
           count(*),
           count(*) FILTER (WHERE l.sla_breached_at IS NULL
                               AND l.sla_first_touch_at IS NOT NULL
                               AND l.sla_first_touch_at <= l.sla_due_at),
           count(*) FILTER (WHERE l.sla_breached_at IS NOT NULL
                               OR l.sla_first_touch_at > l.sla_due_at),
           count(*) FILTER (WHERE l.sla_breached_at IS NULL AND l.sla_first_touch_at IS NULL),
           coalesce(sum(extract(epoch FROM (l.sla_first_touch_at - l.created_at)) / 60.0)
                      FILTER (WHERE l.sla_first_touch_at IS NOT NULL), 0),
           count(*) FILTER (WHERE l.sla_first_touch_at IS NOT NULL)
      FROM lead l
     WHERE l.deleted_at IS NULL AND l.merged_into_id IS NULL AND l.sla_due_at IS NOT NULL
     GROUP BY 2, 3, 4, 5, 6`,
};

export interface RefreshResult {
  readonly tenants: number;
  /** Rows written per tenant per model. A tenant skipped for a lock has `{}`. */
  readonly rows: Record<string, Partial<Record<ReadModel, number>>>;
}

@Injectable()
export class ReadModelRefresher {
  constructor(
    private readonly db: TenantDb,
    @Inject(TENANT_DIRECTORY) private readonly tenants: TenantDirectory,
  ) {}

  /** Every tenant in the directory. The job's outer entry point calls this. */
  async refreshAll(): Promise<RefreshResult> {
    const rows: Record<string, Partial<Record<ReadModel, number>>> = {};
    const tenantIds = this.tenants.all();

    for (const tenantId of tenantIds) {
      rows[tenantId] = await runAsSystem(tenantId, 'reporting.refresh', newId(), () =>
        this.refreshCurrentTenant(),
      );
    }

    return { tenants: tenantIds.length, rows };
  }

  /** The tenant in scope. One transaction: readers see old or new, never half. */
  async refreshCurrentTenant(): Promise<Partial<Record<ReadModel, number>>> {
    return this.db.transaction('reporting.refresh', async (tx) => {
      // Two workers firing the same hourly job must not both rebuild: the
      // second would block on the first's DELETE and then redo its work. A
      // try-lock lets it skip instead.
      const lock = await tx.client.query<{ locked: boolean }>(
        `SELECT pg_try_advisory_xact_lock(hashtext('reporting-refresh:' || $1)) AS locked`,
        [tx.context.tenantId],
      );
      if (!lock.rows[0]?.locked) return {};

      const counts: Partial<Record<ReadModel, number>> = {};

      for (const model of READ_MODELS) {
        const started = Date.now();
        await tx.client.query(`DELETE FROM report_${model} WHERE tenant_id = $1`, [
          tx.context.tenantId,
        ]);
        const inserted = await tx.client.query(REBUILD[model]);
        const rowCount = inserted.rowCount ?? 0;
        counts[model] = rowCount;

        await tx.client.query(
          `INSERT INTO report_refresh (tenant_id, model, refreshed_at, row_count, duration_ms)
           VALUES ($1, $2, now(), $3, $4)
           ON CONFLICT (tenant_id, model) DO UPDATE
             SET refreshed_at = excluded.refreshed_at,
                 row_count = excluded.row_count,
                 duration_ms = excluded.duration_ms`,
          [tx.context.tenantId, model, rowCount, Date.now() - started],
        );
      }

      return counts;
    });
  }
}
