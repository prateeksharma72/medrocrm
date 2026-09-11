import { Injectable } from '@nestjs/common';
import { and, eq, isNull, type SQL } from 'drizzle-orm';
import { DomainEventType } from '@medro/shared';
import { AuditWriter } from '../../../../shared-kernel/audit/audit.writer.js';
import { TenantDb, type TenantTransaction } from '../../../../shared-kernel/db/tenant-db.js';
import { NotFoundError, ValidationError } from '../../../../shared-kernel/errors/problem.js';
import { newId, type Uuid } from '../../../../shared-kernel/ids/uuidv7.js';
import { publish } from '../../../../shared-kernel/outbox/publish.js';
import {
  buildListQuery,
  paginate,
  type ListQueryInput,
  type ListQuerySpec,
} from '../../../../shared-kernel/query/list-query.js';
import type { SecurityPrincipal } from '../../../../shared-kernel/security/principal.js';
import { AccessService } from '../../../identity/index.js';
import { CustomFieldService } from '../../../admin/index.js';
import { opportunity } from '../domain/opportunity.schema.js';
import {
  forecastCategoryFor,
  isStale,
  type StageDefinition,
} from '../domain/stage-rules.js';

/**
 * Opportunities (FR-04.2, FR-04.4).
 *
 * Creation, the record itself, the list, and the stale-deal view. Stage moves
 * and closing live in `StageService`, line items in `LineItemService` — all
 * three write this table, but the rules they enforce are different enough that
 * one class would be a list of unrelated methods.
 *
 * Two invariants this service is responsible for:
 *
 * **`amount_base` is snapshotted with its rate** (TAD 3.1). A deal signed at
 * AED 24 stays at AED 24 in every report, whatever the rate does afterwards.
 *
 * **A deal is created at the first stage of its pipeline, never at a chosen
 * one.** A deal that could be created directly at "Verbal Yes" would skip every
 * exit criterion FR-04.1 exists to enforce.
 */
export interface CreateOpportunityInput {
  readonly name: string;
  readonly accountId: string;
  readonly primaryContactId?: string | null | undefined;
  readonly pipelineKey: string;
  readonly ownerId: string;
  readonly ownerTeamId?: string | null | undefined;
  readonly businessLine: 'services' | 'medroworks' | 'both';
  readonly amount?: number | undefined;
  readonly currency?: string | undefined;
  readonly expectedClose?: string | null | undefined;
  readonly dealType?: string | undefined;
  readonly sourceId?: string | null | undefined;
  readonly subscriptionId?: string | null | undefined;
  readonly convertedFromLeadId?: string | null | undefined;
  readonly nextStep?: string | null | undefined;
  readonly nextStepDate?: string | null | undefined;
  /** The FR-02.12 snapshot, copied so later edits to the lead cannot change it. */
  readonly qualification?: Record<string, unknown> | undefined;
  readonly customFields?: Record<string, unknown> | undefined;
}

export interface OpportunityRow {
  [key: string]: unknown;
  id: string;
  name: string;
  accountId: string;
  pipelineId: string;
  stageId: string;
  ownerId: string;
  ownerTeamId: string | null;
  amount: string;
  currency: string;
  amountBase: string;
  probability: number;
  forecastCategory: string;
  expectedClose: string | null;
  status: string;
  businessLine: string;
  amountLocked: boolean;
  handoffSummary: Record<string, unknown> | null;
  lastActivityAt: Date | null;
  stageEnteredAt: Date;
  createdAt: Date;
  customFields: Record<string, unknown>;
}

@Injectable()
export class OpportunityService {
  constructor(
    private readonly db: TenantDb,
    private readonly audit: AuditWriter,
    private readonly access: AccessService,
    private readonly customFields: CustomFieldService,
  ) {}

  // -------------------------------------------------------------------------
  // Writes
  // -------------------------------------------------------------------------

  async create(
    principal: SecurityPrincipal,
    input: Omit<CreateOpportunityInput, 'ownerId'> & {
      ownerId?: string | null | undefined;
    },
  ): Promise<{ opportunityId: Uuid; stageId: string; probability: number }> {
    this.access.requirePermission(principal, 'deal.write');
    await this.customFields.validate('opportunity', input.customFields ?? {});

    return this.db.transaction('opportunity.create', async (tx) =>
      this.createInTransaction(tx, {
        ...input,
        ownerId: input.ownerId ?? principal.userId,
        ownerTeamId: input.ownerTeamId ?? principal.teamId ?? null,
      }),
    );
  }

  /**
   * Creates an opportunity at the first stage of the named pipeline, inside the
   * caller's transaction (FR-02.13 conversion, FR-03.5 renewals).
   */
  async createInTransaction(
    tx: TenantTransaction,
    input: CreateOpportunityInput,
  ): Promise<{ opportunityId: Uuid; stageId: string; probability: number }> {
    const stage = await tx.client.query<{
      stage_id: string;
      pipeline_id: string;
      probability: number;
      kind: string;
      stage_key: string;
    }>(
      `SELECT s.id AS stage_id, p.id AS pipeline_id, s.probability, s.kind,
              s.key AS stage_key
         FROM pipeline p
         JOIN stage s ON s.pipeline_id = p.id AND s.deleted_at IS NULL
        WHERE p.key = $1 AND p.deleted_at IS NULL AND p.active = true
        ORDER BY s.position ASC
        LIMIT 1`,
      [input.pipelineKey],
    );

    const entry = stage.rows[0];
    if (!entry) {
      throw new ValidationError([
        {
          field: 'pipelineKey',
          code: 'unknown_pipeline',
          detail: `No active pipeline with key "${input.pipelineKey}".`,
        },
      ]);
    }

    const currency = input.currency ?? 'INR';
    const amount = input.amount ?? 0;
    const { rate, rateDate } = await this.rateFor(tx, currency);
    const forecastCategory = forecastCategoryFor({
      id: entry.stage_id,
      key: entry.stage_key,
      name: entry.stage_key,
      probability: entry.probability,
      kind: entry.kind as StageDefinition['kind'],
      requiredFields: [],
      checklist: [],
      stagnationDays: null,
    });

    const opportunityId = newId();

    await tx.client.query(
      `INSERT INTO opportunity (
         id, tenant_id, owner_id, owner_team_id, account_id, primary_contact_id,
         pipeline_id, stage_id, name, amount, currency, amount_base, fx_rate,
         fx_rate_date, probability, expected_close, forecast_category, deal_type,
         business_line, source_id, converted_from_lead_id, subscription_id,
         next_step, next_step_date, qualification, custom_fields,
         created_at, created_by, updated_at, updated_by
       ) VALUES (
         $1, $2, $3, $4, $5, $6,
         $7, $8, $9, $10, $11, $12, $13,
         $14, $15, $16, $17::forecast_cat, $18,
         $19::business_line, $20, $21, $22,
         $23, $24, $25, $26,
         now(), $27, now(), $27
       )`,
      [
        opportunityId,
        tx.context.tenantId,
        input.ownerId,
        input.ownerTeamId ?? null,
        input.accountId,
        input.primaryContactId ?? null,
        entry.pipeline_id,
        entry.stage_id,
        input.name,
        amount,
        currency,
        // Snapshotted at write time with the rate that applied then (TAD 3.1),
        // so a later FX change never restates this deal.
        (amount * rate).toFixed(2),
        rate,
        rateDate,
        entry.probability,
        input.expectedClose ?? null,
        forecastCategory,
        input.dealType ?? 'new',
        input.businessLine,
        input.sourceId ?? null,
        input.convertedFromLeadId ?? null,
        input.subscriptionId ?? null,
        input.nextStep ?? null,
        input.nextStepDate ?? null,
        JSON.stringify(input.qualification ?? {}),
        JSON.stringify(input.customFields ?? {}),
        tx.context.userId,
      ],
    );

    // The first stage entry, so velocity reports have a starting point rather
    // than inferring one from created_at (FR-09.2).
    await tx.client.query(
      `INSERT INTO opportunity_stage_history
         (id, tenant_id, opportunity_id, from_stage_id, to_stage_id, changed_by)
       VALUES ($1, $2, $3, NULL, $4, $5)`,
      [newId(), tx.context.tenantId, opportunityId, entry.stage_id, tx.context.userId],
    );

    await this.audit.write(tx, {
      action: 'create',
      objectType: 'opportunity',
      objectId: opportunityId,
      after: {
        name: input.name,
        accountId: input.accountId,
        pipeline: input.pipelineKey,
        amount,
        currency,
      },
    });

    await publish(tx, {
      type: DomainEventType.OpportunityCreated,
      aggregateType: 'opportunity',
      aggregateId: opportunityId,
      payload: {
        opportunityId,
        accountId: input.accountId,
        pipelineKey: input.pipelineKey,
        ownerId: input.ownerId,
        amount,
        currency,
        convertedFromLeadId: input.convertedFromLeadId ?? null,
        subscriptionId: input.subscriptionId ?? null,
      },
    });

    return {
      opportunityId,
      stageId: entry.stage_id,
      probability: entry.probability,
    };
  }

  /**
   * Updates a deal (FR-04.2, FR-04.3 inline edit).
   *
   * Two rules that are not obvious from the column list:
   *
   *   A manual `amount` is refused while line items exist (FR-04.8). The lock
   *   flag is the record of that, and the error says which.
   *
   *   Overriding `probability` or `forecastCategory` stamps the override, so
   *   the next stage move leaves it alone. Without the flag, a deliberate
   *   "this is only 20% whatever the stage says" would be silently reset by the
   *   next drag on the board.
   */
  async update(
    principal: SecurityPrincipal,
    opportunityId: string,
    patch: Record<string, unknown>,
  ): Promise<void> {
    this.access.requirePermission(principal, 'deal.write');
    const before = await this.requireVisible(principal, opportunityId, 'deal.write');

    if (patch.amount !== undefined && before.amountLocked) {
      throw new ValidationError([
        {
          field: 'amount',
          code: 'amount_derived',
          detail:
            'This deal has line items, so its amount is derived. Edit the line items instead.',
        },
      ]);
    }

    if (patch.customFields) {
      await this.customFields.validate(
        'opportunity',
        patch.customFields as Record<string, unknown>,
      );
    }

    await this.db.transaction('opportunity.update', async (tx) => {
      const assignments: string[] = [];
      const values: unknown[] = [];
      const set = (column: string, value: unknown): void => {
        values.push(value);
        assignments.push(`${column} = $${values.length}`);
      };

      if (patch.name !== undefined) set('name', patch.name);
      if (patch.expectedClose !== undefined)
        set('expected_close', patch.expectedClose);
      if (patch.ownerId !== undefined) set('owner_id', patch.ownerId);
      if (patch.ownerTeamId !== undefined) set('owner_team_id', patch.ownerTeamId);
      if (patch.primaryContactId !== undefined)
        set('primary_contact_id', patch.primaryContactId);
      if (patch.nextStep !== undefined) set('next_step', patch.nextStep);
      if (patch.nextStepDate !== undefined) set('next_step_date', patch.nextStepDate);
      if (patch.competitorId !== undefined) set('competitor_id', patch.competitorId);
      if (patch.competitor !== undefined) set('competitor', patch.competitor);
      if (patch.customFields !== undefined)
        set('custom_fields', JSON.stringify(patch.customFields));

      if (patch.probability !== undefined) {
        set('probability', patch.probability);
        assignments.push('probability_overridden = true');
      }
      if (patch.forecastCategory !== undefined) {
        set('forecast_category', patch.forecastCategory);
        assignments[assignments.length - 1] += '::forecast_cat';
        assignments.push('forecast_overridden = true');
      }

      if (patch.amount !== undefined || patch.currency !== undefined) {
        const amount = Number(patch.amount ?? before.amount);
        const currency = String(patch.currency ?? before.currency);
        const { rate, rateDate } = await this.rateFor(tx, currency);
        set('amount', amount);
        set('currency', currency);
        set('amount_base', (amount * rate).toFixed(2));
        set('fx_rate', rate);
        set('fx_rate_date', rateDate);
      }

      if (assignments.length === 0) return;

      values.push(principal.userId);
      assignments.push(`updated_by = $${values.length}`);
      values.push(opportunityId);

      await tx.client.query(
        `UPDATE opportunity SET ${assignments.join(', ')}, updated_at = now()
          WHERE id = $${values.length}`,
        values,
      );

      const after = await this.loadRowIn(tx, opportunityId);
      await this.audit.writeDiff(tx, {
        objectType: 'opportunity',
        objectId: opportunityId,
        before: before as unknown as Record<string, unknown>,
        after: after as unknown as Record<string, unknown>,
      });
    });
  }

  // -------------------------------------------------------------------------
  // Reads
  // -------------------------------------------------------------------------

  async get(
    principal: SecurityPrincipal,
    opportunityId: string,
  ): Promise<OpportunityRow> {
    return this.requireVisible(principal, opportunityId, 'deal.read');
  }

  async list(
    principal: SecurityPrincipal,
    input: ListQueryInput,
  ): Promise<{ items: OpportunityRow[]; nextCursor: string | null }> {
    const acl = this.access.recordAclPredicate(principal, 'deal.read', {
      ownerId: opportunity.ownerId,
      ownerTeamId: opportunity.ownerTeamId,
    });

    const visible = and(isNull(opportunity.deletedAt), ...(acl ? [acl] : [])) as SQL;
    const plan = buildListQuery(input, await this.specFor(), visible);

    const rows = await this.db.read('opportunity.list', async ({ db }) =>
      db
        .select(this.columns())
        .from(opportunity)
        .where(plan.where)
        .orderBy(...plan.orderBy)
        .limit(plan.limit),
    );

    return paginate(
      rows as OpportunityRow[],
      plan,
      (row) => this.sortValueOf(row, plan.sort.field),
      (row) => row.id,
    );
  }

  /**
   * Deals that have gone quiet (FR-04.4).
   *
   * The threshold is the stage's own `stagnation_days` — 14 for services, 7 for
   * the MedroWorks trial stages (Appendix B) — so the query joins the stage
   * rather than taking a single global number that would be wrong for one of
   * them.
   */
  async stale(
    principal: SecurityPrincipal,
    pipelineKey?: string,
  ): Promise<
    Array<{
      id: string;
      name: string;
      stage: string;
      ownerId: string;
      amountBase: string;
      daysSilent: number;
      threshold: number;
    }>
  > {
    const scope = this.access.requirePermission(principal, 'deal.read');

    const result = await this.db.read('opportunity.stale', async ({ client }) =>
      client.query<{
        id: string;
        name: string;
        stage: string;
        owner_id: string;
        amount_base: string;
        days_silent: string;
        threshold: number;
      }>(
        `SELECT o.id, o.name, s.name AS stage, o.owner_id,
                o.amount_base::text AS amount_base,
                floor(extract(epoch from now() - coalesce(o.last_activity_at,
                      o.stage_entered_at)) / 86400)::text AS days_silent,
                s.stagnation_days AS threshold
           FROM opportunity o
           JOIN stage s ON s.id = o.stage_id
           JOIN pipeline p ON p.id = o.pipeline_id
          WHERE o.deleted_at IS NULL
            AND o.status = 'open'
            AND s.stagnation_days IS NOT NULL
            AND coalesce(o.last_activity_at, o.stage_entered_at)
                < now() - (s.stagnation_days || ' days')::interval
            AND ($1::text IS NULL OR p.key = $1)
            AND ($2::uuid IS NULL OR o.owner_id = $2)
            AND ($3::uuid IS NULL OR o.owner_team_id = $3)
          ORDER BY coalesce(o.last_activity_at, o.stage_entered_at) ASC
          LIMIT 200`,
        [
          pipelineKey ?? null,
          scope === 'own' ? principal.userId : null,
          scope === 'team' ? principal.teamId : null,
        ],
      ),
    );

    return result.rows.map((row) => ({
      id: row.id,
      name: row.name,
      stage: row.stage,
      ownerId: row.owner_id,
      amountBase: row.amount_base,
      daysSilent: Number(row.days_silent),
      threshold: row.threshold,
    }));
  }

  /** Open deals by account, for the 360 roll-up (FR-03.1, FR-03.3). */
  async openValueByAccount(
    accountIds: readonly string[],
  ): Promise<Record<string, number>> {
    if (accountIds.length === 0) return {};

    const result = await this.db.read('opportunity.openByAccount', async ({ client }) =>
      client.query<{ account_id: string; total: string }>(
        `SELECT account_id, coalesce(sum(amount_base), 0)::text AS total
           FROM opportunity
          WHERE account_id = ANY($1::uuid[])
            AND deleted_at IS NULL AND status = 'open'
          GROUP BY account_id`,
        [accountIds],
      ),
    );

    const totals: Record<string, number> = {};
    for (const row of result.rows) totals[row.account_id] = Number(row.total);
    return totals;
  }

  /** Every deal on an account, open and closed, for the 360 tab (FR-03.3). */
  async forAccount(accountId: string): Promise<
    Array<{
      id: string;
      name: string;
      pipeline: string;
      stage: string;
      amountBase: string;
      status: string;
      expectedClose: string | null;
      ownerId: string;
    }>
  > {
    const result = await this.db.read('opportunity.forAccount', async ({ client }) =>
      client.query<{
        id: string;
        name: string;
        pipeline: string;
        stage: string;
        amount_base: string;
        status: string;
        expected_close: string | null;
        owner_id: string;
      }>(
        `SELECT o.id, o.name, p.name AS pipeline, s.name AS stage,
                o.amount_base::text AS amount_base, o.status,
                o.expected_close::text AS expected_close, o.owner_id
           FROM opportunity o
           JOIN pipeline p ON p.id = o.pipeline_id
           JOIN stage s ON s.id = o.stage_id
          WHERE o.account_id = $1 AND o.deleted_at IS NULL
          ORDER BY (o.status = 'open') DESC, o.created_at DESC`,
        [accountId],
      ),
    );

    return result.rows.map((row) => ({
      id: row.id,
      name: row.name,
      pipeline: row.pipeline,
      stage: row.stage,
      amountBase: row.amount_base,
      status: row.status,
      expectedClose: row.expected_close,
      ownerId: row.owner_id,
    }));
  }

  async byId(opportunityId: string): Promise<OpportunityRow | null> {
    return this.loadRow(opportunityId);
  }

  /** Used by the lead module's conversion to verify the pipeline exists. */
  async assertPipelineExists(pipelineKey: string): Promise<void> {
    const result = await this.db.read('opportunity.pipelineCheck', async ({ client }) =>
      client.query(`SELECT 1 FROM pipeline WHERE key = $1 AND active = true`, [
        pipelineKey,
      ]),
    );
    if (result.rowCount === 0) {
      throw new NotFoundError('Pipeline', pipelineKey);
    }
  }

  /** Whether this deal is past its stage's stagnation threshold, for one row. */
  staleFlagFor(
    stage: StageDefinition,
    row: { lastActivityAt: Date | null; stageEnteredAt: Date },
    now = new Date(),
  ): boolean {
    return isStale(stage, row.lastActivityAt, row.stageEnteredAt, now);
  }

  /**
   * The FX rate effective today for a currency.
   *
   * Read with raw SQL rather than by importing the admin module's Drizzle
   * schema, which the boundary rule forbids. INR is the base and needs no row.
   */
  async rateFor(
    tx: TenantTransaction,
    currency: string,
  ): Promise<{ rate: number; rateDate: string | null }> {
    if (currency === 'INR') {
      return { rate: 1, rateDate: null };
    }

    const result = await tx.client.query<{ rate: string; on: string }>(
      `SELECT rate_to_inr::text AS rate, to_char(effective_from,'YYYY-MM-DD') AS on
         FROM currency_rate
        WHERE currency = $1 AND effective_from <= current_date
        ORDER BY effective_from DESC
        LIMIT 1`,
      [currency],
    );

    const row = result.rows[0];
    if (!row) {
      // Refusing beats defaulting to 1.0, which would silently record an AED
      // deal as though it were INR.
      throw new ValidationError([
        {
          field: 'currency',
          code: 'no_rate',
          detail: `No exchange rate for ${currency}.`,
        },
      ]);
    }

    return { rate: Number(row.rate), rateDate: row.on };
  }

  // -------------------------------------------------------------------------
  // Internals
  // -------------------------------------------------------------------------

  private async requireVisible(
    principal: SecurityPrincipal,
    opportunityId: string,
    permission: string,
  ): Promise<OpportunityRow> {
    const row = await this.loadRow(opportunityId);
    if (!row) throw new NotFoundError('Opportunity', opportunityId);
    this.access.assertRecordVisible(principal, permission, {
      ownerId: row.ownerId,
      ownerTeamId: row.ownerTeamId,
    });
    return row;
  }

  private columns() {
    return {
      id: opportunity.id,
      name: opportunity.name,
      accountId: opportunity.accountId,
      pipelineId: opportunity.pipelineId,
      stageId: opportunity.stageId,
      ownerId: opportunity.ownerId,
      ownerTeamId: opportunity.ownerTeamId,
      amount: opportunity.amount,
      currency: opportunity.currency,
      amountBase: opportunity.amountBase,
      probability: opportunity.probability,
      forecastCategory: opportunity.forecastCategory,
      expectedClose: opportunity.expectedClose,
      status: opportunity.status,
      businessLine: opportunity.businessLine,
      amountLocked: opportunity.amountLocked,
      handoffSummary: opportunity.handoffSummary,
      lastActivityAt: opportunity.lastActivityAt,
      stageEnteredAt: opportunity.stageEnteredAt,
      createdAt: opportunity.createdAt,
      customFields: opportunity.customFields,
    };
  }

  private async loadRow(opportunityId: string): Promise<OpportunityRow | null> {
    const rows = await this.db.read('opportunity.row', async ({ db }) =>
      db
        .select(this.columns())
        .from(opportunity)
        .where(
          and(eq(opportunity.id, opportunityId), isNull(opportunity.deletedAt)),
        )
        .limit(1),
    );
    return (rows[0] as OpportunityRow | undefined) ?? null;
  }

  private async loadRowIn(
    tx: TenantTransaction,
    opportunityId: string,
  ): Promise<OpportunityRow | null> {
    const rows = await tx.db
      .select(this.columns())
      .from(opportunity)
      .where(eq(opportunity.id, opportunityId))
      .limit(1);
    return (rows[0] as OpportunityRow | undefined) ?? null;
  }

  private sortValueOf(row: OpportunityRow, field: string): unknown {
    switch (field) {
      case 'amount_base':
        return row.amountBase;
      case 'expected_close':
        return row.expectedClose;
      case 'name':
        return row.name;
      case 'last_activity_at':
        return row.lastActivityAt;
      default:
        return row.createdAt;
    }
  }

  private async specFor(): Promise<ListQuerySpec> {
    return {
      columns: {
        name: opportunity.name,
        account_id: opportunity.accountId,
        pipeline_id: opportunity.pipelineId,
        stage_id: opportunity.stageId,
        owner_id: opportunity.ownerId,
        owner_team_id: opportunity.ownerTeamId,
        amount_base: opportunity.amountBase,
        currency: opportunity.currency,
        probability: opportunity.probability,
        forecast_category: opportunity.forecastCategory,
        expected_close: opportunity.expectedClose,
        status: opportunity.status,
        business_line: opportunity.businessLine,
        last_activity_at: opportunity.lastActivityAt,
        created_at: opportunity.createdAt,
        updated_at: opportunity.updatedAt,
      },
      customFields: opportunity.customFields,
      customFieldTypes: await this.customFields.filterTypesFor('opportunity'),
      tiebreaker: opportunity.id,
      defaultSort: { field: 'created_at', direction: 'desc' },
      maxLimit: 200,
    };
  }
}
