import { Injectable } from '@nestjs/common';
import { TenantDb } from '../../../../shared-kernel/db/tenant-db.js';
import { NotFoundError } from '../../../../shared-kernel/errors/problem.js';
import type { SecurityPrincipal } from '../../../../shared-kernel/security/principal.js';
import { AccessService } from '../../../identity/index.js';

/**
 * The Kanban board (FR-04.3).
 *
 * "Kanban board grouped by stage with per-stage totals; drag to move; inline
 * edit; filters by owner, line, territory, value." Returns every stage of the
 * pipeline including the empty ones — a board that hid an empty column would
 * leave a user with nowhere to drag a card to.
 *
 * It runs as **two** queries over `idx_opp_board`, and the split is the whole
 * performance story. A single pass with window functions had to fetch every
 * open deal in the pipeline before it could rank any of them, so at 20k deals
 * the planner correctly chose a sequential scan and 20k rows crossed the wire
 * to render 50 cards a column. Split, the totals are an aggregate the covering
 * index answers, and the cards are a LATERAL top-N per stage that walks the
 * index and stops. A test asserts the plan, not just the clock — a sequential
 * scan over 20k rows is still fast enough to pass a timing test.
 *
 * The ACL is composed into the same predicate rather than filtering afterwards:
 * a per-stage total computed over rows the user may not see would leak their
 * value, which is exactly the thing TAD 2.5 is protecting.
 */
export interface BoardCard {
  id: string;
  name: string;
  accountId: string;
  ownerId: string;
  amount: string;
  amountBase: string;
  currency: string;
  probability: number;
  forecastCategory: string;
  expectedClose: string | null;
  lastActivityAt: Date | null;
  stale: boolean;
}

export interface BoardColumn {
  stageId: string;
  key: string;
  name: string;
  position: number;
  probability: number;
  kind: string;
  count: number;
  totalBase: string;
  weightedBase: string;
  cards: BoardCard[];
}

export interface Board {
  pipeline: { id: string; key: string; name: string };
  columns: BoardColumn[];
  totals: { count: number; totalBase: string; weightedBase: string };
}

/** Cards per column. A board is a working surface, not a list view. */
const CARDS_PER_COLUMN = 50;

@Injectable()
export class BoardService {
  constructor(
    private readonly db: TenantDb,
    private readonly access: AccessService,
  ) {}

  async board(
    principal: SecurityPrincipal,
    pipelineKey: string,
    filters: {
      ownerId?: string | undefined;
      territoryId?: string | undefined;
      businessLine?: string | undefined;
      minAmount?: number | undefined;
    } = {},
  ): Promise<Board> {
    const scope = this.access.requirePermission(principal, 'deal.read');

    const pipeline = await this.db.read('board.pipeline', async ({ client }) =>
      client.query<{ id: string; key: string; name: string }>(
        `SELECT id, key, name FROM pipeline
          WHERE key = $1 AND deleted_at IS NULL AND active = true`,
        [pipelineKey],
      ),
    );
    const found = pipeline.rows[0];
    if (!found) throw new NotFoundError('Pipeline', pipelineKey);

    const stages = await this.db.read('board.stages', async ({ client }) =>
      client.query<{
        id: string;
        key: string;
        name: string;
        position: number;
        probability: number;
        kind: string;
        stagnation_days: number | null;
      }>(
        `SELECT id, key, name, position, probability, kind, stagnation_days
           FROM stage
          WHERE pipeline_id = $1 AND deleted_at IS NULL
          ORDER BY position`,
        [found.id],
      ),
    );

    // `own` and `team` narrow the predicate; `all` adds nothing. Passed as
    // parameters rather than string-built SQL so the plan is reused across
    // callers with different scopes.
    const ownerScope = scope === 'own' ? principal.userId : null;
    const teamScope = scope === 'team' ? principal.teamId : null;

    // Two queries, not one.
    //
    // The first shape of this was a single pass that fetched every open deal
    // and computed the totals with window functions. At 20k open deals the
    // planner correctly chose a sequential scan for it — the query asked for
    // every row, so no index could help — and 20k rows crossed the wire to
    // build a board that shows 50 cards a column.
    //
    // Split, each half becomes selective: the totals are an aggregate the
    // covering index answers without touching the heap, and the cards are a
    // top-N per stage that walks `idx_opp_board` backwards and stops.
    const totals = await this.db.read('board.totals', async ({ client }) =>
      client.query<{
        stage_id: string;
        stage_count: string;
        stage_total: string;
        stage_weighted: string;
      }>(
        `SELECT o.stage_id,
                count(*)::text AS stage_count,
                sum(o.amount_base)::text AS stage_total,
                sum(o.amount_base * o.probability / 100.0)::text AS stage_weighted
           FROM opportunity o
          WHERE o.tenant_id = current_setting('app.tenant_id')::uuid
            AND o.pipeline_id = $1
            AND o.deleted_at IS NULL
            AND o.status = 'open'
            AND ($2::uuid IS NULL OR o.owner_id = $2)
            AND ($3::uuid IS NULL OR o.owner_team_id = $3)
            AND ($4::uuid IS NULL OR o.owner_id = $4)
            AND ($5::business_line IS NULL OR o.business_line = $5)
            AND ($6::numeric IS NULL OR o.amount_base >= $6)
            AND ($7::uuid IS NULL OR EXISTS (
                  SELECT 1 FROM account a
                   WHERE a.id = o.account_id AND a.territory_id = $7))
          GROUP BY o.stage_id`,
        [
          found.id,
          ownerScope,
          teamScope,
          filters.ownerId ?? null,
          filters.businessLine ?? null,
          filters.minAmount ?? null,
          filters.territoryId ?? null,
        ],
      ),
    );

    const deals = await this.db.read('board.deals', async ({ client }) =>
      client.query<{
        stage_id: string;
        id: string;
        name: string;
        account_id: string;
        owner_id: string;
        amount: string;
        amount_base: string;
        currency: string;
        probability: number;
        forecast_category: string;
        expected_close: string | null;
        last_activity_at: Date | null;
        stage_entered_at: Date;
      }>(
        // LATERAL per stage: one index walk each, ordered and stopped at the
        // column's page size. A window function over the whole pipeline would
        // have to read every row before it could rank any of them.
        `SELECT c.stage_id, c.id, c.name, c.account_id, c.owner_id,
                c.amount::text AS amount, c.amount_base::text AS amount_base,
                c.currency, c.probability, c.forecast_category::text,
                c.expected_close::text AS expected_close,
                c.last_activity_at, c.stage_entered_at
           FROM stage s
           JOIN LATERAL (
             SELECT o.stage_id, o.id, o.name, o.account_id, o.owner_id,
                    o.amount, o.amount_base, o.currency, o.probability,
                    o.forecast_category, o.expected_close, o.last_activity_at,
                    o.stage_entered_at, o.created_at
               FROM opportunity o
              WHERE o.tenant_id = current_setting('app.tenant_id')::uuid
                AND o.pipeline_id = $1
                AND o.stage_id = s.id
                AND o.deleted_at IS NULL
                AND o.status = 'open'
                AND ($2::uuid IS NULL OR o.owner_id = $2)
                AND ($3::uuid IS NULL OR o.owner_team_id = $3)
                AND ($4::uuid IS NULL OR o.owner_id = $4)
                AND ($5::business_line IS NULL OR o.business_line = $5)
                AND ($6::numeric IS NULL OR o.amount_base >= $6)
                AND ($7::uuid IS NULL OR EXISTS (
                      SELECT 1 FROM account a
                       WHERE a.id = o.account_id AND a.territory_id = $7))
              ORDER BY o.created_at DESC
              LIMIT $8
           ) AS c ON true
          WHERE s.pipeline_id = $1 AND s.deleted_at IS NULL
          ORDER BY s.position, c.created_at DESC`,
        [
          found.id,
          ownerScope,
          teamScope,
          filters.ownerId ?? null,
          filters.businessLine ?? null,
          filters.minAmount ?? null,
          filters.territoryId ?? null,
          CARDS_PER_COLUMN,
        ],
      ),
    );

    const totalsByStage = new Map(
      totals.rows.map((row) => [row.stage_id, row]),
    );

    const now = new Date();
    const byStage = new Map<string, typeof deals.rows>();
    for (const row of deals.rows) {
      const list = byStage.get(row.stage_id) ?? [];
      list.push(row);
      byStage.set(row.stage_id, list);
    }

    const columns: BoardColumn[] = stages.rows.map((stage) => {
      const rows = byStage.get(stage.id) ?? [];
      const total = totalsByStage.get(stage.id);

      return {
        stageId: stage.id,
        key: stage.key,
        name: stage.name,
        position: stage.position,
        probability: stage.probability,
        kind: stage.kind,
        count: total ? Number(total.stage_count) : 0,
        totalBase: total ? Number(total.stage_total).toFixed(2) : '0.00',
        weightedBase: total ? Number(total.stage_weighted).toFixed(2) : '0.00',
        cards: rows
          .map((row) => ({
            id: row.id,
            name: row.name,
            accountId: row.account_id,
            ownerId: row.owner_id,
            amount: row.amount,
            amountBase: row.amount_base,
            currency: row.currency,
            probability: row.probability,
            forecastCategory: row.forecast_category,
            expectedClose: row.expected_close,
            lastActivityAt: row.last_activity_at,
            // FR-04.4's flag, computed here rather than stored: it is a
            // function of the clock, and a stored copy would be wrong every
            // morning until something rewrote it.
            stale:
              stage.stagnation_days !== null &&
              (now.getTime() -
                (row.last_activity_at ?? row.stage_entered_at).getTime()) /
                86_400_000 >
                stage.stagnation_days,
          })),
      };
    });

    return {
      pipeline: { id: found.id, key: found.key, name: found.name },
      columns,
      totals: {
        count: columns.reduce((sum, column) => sum + column.count, 0),
        totalBase: columns
          .reduce((sum, column) => sum + Number(column.totalBase), 0)
          .toFixed(2),
        weightedBase: columns
          .reduce((sum, column) => sum + Number(column.weightedBase), 0)
          .toFixed(2),
      },
    };
  }
}
