import { Injectable } from '@nestjs/common';
import { AuditWriter } from '../../../../shared-kernel/audit/audit.writer.js';
import { TenantDb } from '../../../../shared-kernel/db/tenant-db.js';
import { newId, type Uuid } from '../../../../shared-kernel/ids/uuidv7.js';
import type { SecurityPrincipal } from '../../../../shared-kernel/security/principal.js';
import { AccessService } from '../../../identity/index.js';

/**
 * Weighted pipeline, forecast and quota attainment (FR-04.6, FR-09.5).
 *
 * "Weighted pipeline = sum(amount × probability). Forecast by month and
 * quarter, by owner and pipeline. Commit vs upside via forecast category."
 *
 * Everything is computed live. FR-09.4's forecast snapshots are cut from the
 * MVP (CLAUDE.md), which means there is nothing historical to compare against —
 * and a "forecast" that silently meant "as of some unspecified time" would be
 * worse than one that is obviously current.
 *
 * `amount_base` throughout, never `amount`: a forecast that summed AED and INR
 * columns together would be a number with no meaning. The conversion already
 * happened at write time with the rate that applied then (TAD 3.1).
 */
export interface ForecastBucket {
  period: string;
  ownerId: string | null;
  pipelineId: string | null;
  count: number;
  totalBase: string;
  weightedBase: string;
  commitBase: string;
  bestCaseBase: string;
  pipelineBase: string;
}

export interface Attainment {
  holder: { userId: string | null; teamId: string | null };
  periodStart: string;
  periodEnd: string;
  targetBase: string;
  closedWonBase: string;
  attainmentPct: number;
  openWeightedBase: string;
}

@Injectable()
export class ForecastService {
  constructor(
    private readonly db: TenantDb,
    private readonly audit: AuditWriter,
    private readonly access: AccessService,
  ) {}

  /**
   * The weighted pipeline, grouped by period and optionally by owner.
   *
   * `granularity` is month or quarter, which is what FR-04.6 names — grouping
   * is done with `date_trunc` in SQL rather than in the application so the
   * aggregate runs once over the index instead of pulling every deal back.
   */
  async forecast(
    principal: SecurityPrincipal,
    options: {
      granularity?: 'month' | 'quarter' | undefined;
      pipelineId?: string | undefined;
      ownerId?: string | undefined;
      groupByOwner?: boolean | undefined;
      from?: string | undefined;
      to?: string | undefined;
    } = {},
  ): Promise<ForecastBucket[]> {
    const scope = this.access.requirePermission(principal, 'report.read');
    const granularity = options.granularity ?? 'month';
    const groupByOwner = options.groupByOwner ?? false;

    const result = await this.db.read('forecast.weighted', async ({ client }) =>
      client.query<{
        period: string;
        owner_id: string | null;
        pipeline_id: string | null;
        count: string;
        total_base: string;
        weighted_base: string;
        commit_base: string;
        best_case_base: string;
        pipeline_base: string;
      }>(
        `SELECT to_char(date_trunc($1::text, coalesce(o.expected_close,
                    current_date)), 'YYYY-MM-DD') AS period,
                CASE WHEN $2::boolean THEN o.owner_id ELSE NULL END AS owner_id,
                o.pipeline_id,
                count(*)::text AS count,
                sum(o.amount_base)::text AS total_base,
                sum(o.amount_base * o.probability / 100.0)::text AS weighted_base,
                sum(o.amount_base) FILTER (WHERE o.forecast_category = 'commit')::text
                    AS commit_base,
                sum(o.amount_base) FILTER (WHERE o.forecast_category = 'best_case')::text
                    AS best_case_base,
                sum(o.amount_base) FILTER (WHERE o.forecast_category = 'pipeline')::text
                    AS pipeline_base
           FROM opportunity o
          WHERE o.deleted_at IS NULL
            AND o.status = 'open'
            -- 'omitted' is the category a rep uses to say "do not count this".
            -- Including it in a forecast would make the category meaningless.
            AND o.forecast_category <> 'omitted'
            AND ($3::uuid IS NULL OR o.pipeline_id = $3)
            AND ($4::uuid IS NULL OR o.owner_id = $4)
            AND ($5::uuid IS NULL OR o.owner_id = $5)
            AND ($6::uuid IS NULL OR o.owner_team_id = $6)
            AND ($7::date IS NULL OR o.expected_close >= $7)
            AND ($8::date IS NULL OR o.expected_close <= $8)
          GROUP BY 1, 2, 3
          ORDER BY 1, 2`,
        [
          granularity,
          groupByOwner,
          options.pipelineId ?? null,
          options.ownerId ?? null,
          scope === 'own' ? principal.userId : null,
          scope === 'team' ? principal.teamId : null,
          options.from ?? null,
          options.to ?? null,
        ],
      ),
    );

    return result.rows.map((row) => ({
      period: row.period,
      ownerId: row.owner_id,
      pipelineId: row.pipeline_id,
      count: Number(row.count),
      totalBase: this.money(row.total_base),
      weightedBase: this.money(row.weighted_base),
      commitBase: this.money(row.commit_base),
      bestCaseBase: this.money(row.best_case_base),
      pipelineBase: this.money(row.pipeline_base),
    }));
  }

  /**
   * Quota attainment (FR-09.5).
   *
   * Attainment is never stored: it is the sum of closed-won `amount_base` in
   * the window, and a cached copy would be wrong between a close and whatever
   * job refreshed it. A team quota rolls its members up, which is why the
   * closed-won join goes through `app_user.team_id` rather than the deal's
   * `owner_team_id` — a rep who changed teams should count where they are now,
   * not where the deal was created.
   */
  async attainment(
    principal: SecurityPrincipal,
    options: {
      periodStart?: string | undefined;
      userId?: string | undefined;
      teamId?: string | undefined;
    } = {},
  ): Promise<Attainment[]> {
    this.access.requirePermission(principal, 'report.read');

    const result = await this.db.read('forecast.attainment', async ({ client }) =>
      client.query<{
        user_id: string | null;
        team_id: string | null;
        period_start: string;
        period_end: string;
        target_base: string;
        closed_won_base: string;
        open_weighted_base: string;
      }>(
        `SELECT q.user_id, q.team_id,
                q.period_start::text, q.period_end::text,
                q.target_amount_base::text AS target_base,
                coalesce((
                  SELECT sum(o.amount_base) FROM opportunity o
                   WHERE o.deleted_at IS NULL AND o.status = 'won'
                     AND o.won_at::date BETWEEN q.period_start AND q.period_end
                     AND (q.pipeline_id IS NULL OR o.pipeline_id = q.pipeline_id)
                     AND (
                       (q.user_id IS NOT NULL AND o.owner_id = q.user_id)
                       OR (q.team_id IS NOT NULL AND o.owner_id IN (
                             SELECT u.id FROM app_user u WHERE u.team_id = q.team_id))
                     )
                ), 0)::text AS closed_won_base,
                coalesce((
                  SELECT sum(o.amount_base * o.probability / 100.0)
                    FROM opportunity o
                   WHERE o.deleted_at IS NULL AND o.status = 'open'
                     AND o.forecast_category <> 'omitted'
                     AND o.expected_close BETWEEN q.period_start AND q.period_end
                     AND (q.pipeline_id IS NULL OR o.pipeline_id = q.pipeline_id)
                     AND (
                       (q.user_id IS NOT NULL AND o.owner_id = q.user_id)
                       OR (q.team_id IS NOT NULL AND o.owner_id IN (
                             SELECT u.id FROM app_user u WHERE u.team_id = q.team_id))
                     )
                ), 0)::text AS open_weighted_base
           FROM quota q
          WHERE ($1::date IS NULL OR q.period_start = $1)
            AND ($2::uuid IS NULL OR q.user_id = $2)
            AND ($3::uuid IS NULL OR q.team_id = $3)
          ORDER BY q.period_start DESC, q.user_id NULLS FIRST`,
        [options.periodStart ?? null, options.userId ?? null, options.teamId ?? null],
      ),
    );

    return result.rows.map((row) => {
      const target = Number(row.target_base);
      const won = Number(row.closed_won_base);
      return {
        holder: { userId: row.user_id, teamId: row.team_id },
        periodStart: row.period_start,
        periodEnd: row.period_end,
        targetBase: this.money(row.target_base),
        closedWonBase: this.money(row.closed_won_base),
        attainmentPct: target > 0 ? Number(((won / target) * 100).toFixed(1)) : 0,
        openWeightedBase: this.money(row.open_weighted_base),
      };
    });
  }

  /** FR-09.5 quota definition. Manager-only, enforced at the controller. */
  async setQuota(
    principal: SecurityPrincipal,
    input: {
      userId?: string | null | undefined;
      teamId?: string | null | undefined;
      pipelineId?: string | null | undefined;
      periodStart: string;
      periodEnd: string;
      targetAmountBase: number;
      metric?: string | undefined;
    },
  ): Promise<{ id: Uuid }> {
    this.access.requirePermission(principal, 'report.read');

    return this.db.transaction('quota.set', async (tx) => {
      const id = newId();
      const metric = input.metric ?? 'revenue';

      // Upsert on the period: re-stating a quota is a correction, and a second
      // row for the same rep and quarter would double every target.
      //
      // The conflict target has to name the partial index that actually
      // applies, and a quota is held by a user OR a team — so the clause is
      // chosen here rather than trying to write one that covers both. It is
      // derived from which column is set, never from input text.
      const conflictTarget = input.userId
        ? '(tenant_id, user_id, period_start, metric) WHERE user_id IS NOT NULL'
        : '(tenant_id, team_id, period_start, metric) WHERE team_id IS NOT NULL';

      await tx.client.query(
        `INSERT INTO quota
           (id, tenant_id, user_id, team_id, pipeline_id, period_start,
            period_end, target_amount_base, metric, created_at, created_by,
            updated_at, updated_by)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, now(), $10, now(), $10)
         ON CONFLICT ${conflictTarget}
           DO UPDATE SET target_amount_base = excluded.target_amount_base,
                         period_end = excluded.period_end,
                         pipeline_id = excluded.pipeline_id,
                         updated_at = now(),
                         updated_by = excluded.updated_by`,
        [
          id,
          tx.context.tenantId,
          input.userId ?? null,
          input.teamId ?? null,
          input.pipelineId ?? null,
          input.periodStart,
          input.periodEnd,
          input.targetAmountBase,
          metric,
          principal.userId,
        ],
      );

      await this.audit.write(tx, {
        action: 'create',
        objectType: 'quota',
        objectId: id,
        after: { ...input, metric },
      });

      return { id };
    });
  }

  async listQuotas(
    principal: SecurityPrincipal,
  ): Promise<
    Array<{
      id: string;
      userId: string | null;
      teamId: string | null;
      periodStart: string;
      periodEnd: string;
      targetBase: string;
      metric: string;
    }>
  > {
    this.access.requirePermission(principal, 'report.read');

    const result = await this.db.read('quota.list', async ({ client }) =>
      client.query<{
        id: string;
        user_id: string | null;
        team_id: string | null;
        period_start: string;
        period_end: string;
        target_amount_base: string;
        metric: string;
      }>(
        `SELECT id, user_id, team_id, period_start::text, period_end::text,
                target_amount_base::text, metric
           FROM quota ORDER BY period_start DESC`,
      ),
    );

    return result.rows.map((row) => ({
      id: row.id,
      userId: row.user_id,
      teamId: row.team_id,
      periodStart: row.period_start,
      periodEnd: row.period_end,
      targetBase: this.money(row.target_amount_base),
      metric: row.metric,
    }));
  }

  /** `sum()` over no rows is NULL; a money field that reads "null" is a bug. */
  private money(value: string | null): string {
    return value === null ? '0.00' : Number(value).toFixed(2);
  }
}
