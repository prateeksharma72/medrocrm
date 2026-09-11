import { Injectable } from '@nestjs/common';
import { DomainEventType } from '@medro/shared';
import { AuditWriter } from '../../../../shared-kernel/audit/audit.writer.js';
import { TenantDb, type TenantTransaction } from '../../../../shared-kernel/db/tenant-db.js';
import { NotFoundError, ValidationError } from '../../../../shared-kernel/errors/problem.js';
import { newId, type Uuid } from '../../../../shared-kernel/ids/uuidv7.js';
import { publish } from '../../../../shared-kernel/outbox/publish.js';

/**
 * Opportunity creation (FR-04.2) — the subset FR-02.13's conversion needs.
 *
 * Exposed from the pipeline module for the same reason `AccountService` is
 * exposed from `account`: converting a lead has to create an opportunity, and
 * `lead` may not write `pipeline`'s tables (ADR-03). Synchronous and inside the
 * caller's transaction, because "conversion creates the three records, links
 * them" is atomic or it is nothing.
 *
 * The rest of FR-04 — stage moves with exit criteria, line items, forecast —
 * arrives with its own task. What is here is what conversion writes.
 */
export interface CreateOpportunityInput {
  readonly name: string;
  readonly accountId: string;
  readonly primaryContactId?: string | null;
  readonly pipelineKey: string;
  readonly ownerId: string;
  readonly ownerTeamId?: string | null;
  readonly businessLine: 'services' | 'medroworks' | 'both';
  readonly amount?: number;
  readonly currency?: string;
  readonly expectedClose?: string | null;
  readonly sourceId?: string | null;
  readonly convertedFromLeadId?: string | null;
  /** The FR-02.12 snapshot, copied so later edits to the lead cannot change it. */
  readonly qualification?: Record<string, unknown>;
  readonly customFields?: Record<string, unknown>;
}

@Injectable()
export class OpportunityService {
  constructor(
    private readonly db: TenantDb,
    private readonly audit: AuditWriter,
  ) {}

  /**
   * Creates an opportunity at the first stage of the named pipeline.
   *
   * The first stage, not a caller-supplied one: a deal that could be created
   * directly at "Verbal Yes" would skip every exit criterion FR-04.1 exists to
   * enforce. Moving it forward is a stage change, which is where those checks
   * live.
   */
  async createInTransaction(
    tx: TenantTransaction,
    input: CreateOpportunityInput,
  ): Promise<{ opportunityId: Uuid; stageId: string; probability: number }> {
    const stage = await tx.client.query<{
      stage_id: string;
      pipeline_id: string;
      probability: number;
    }>(
      `SELECT s.id AS stage_id, p.id AS pipeline_id, s.probability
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

    const opportunityId = newId();

    await tx.client.query(
      `INSERT INTO opportunity (
         id, tenant_id, owner_id, owner_team_id, account_id, primary_contact_id,
         pipeline_id, stage_id, name, amount, currency, amount_base, fx_rate,
         fx_rate_date, probability, expected_close, business_line, source_id,
         converted_from_lead_id, qualification, custom_fields,
         created_at, created_by, updated_at, updated_by
       ) VALUES (
         $1, $2, $3, $4, $5, $6,
         $7, $8, $9, $10, $11, $12, $13,
         $14, $15, $16, $17::business_line, $18,
         $19, $20, $21,
         now(), $22, now(), $22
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
        input.businessLine,
        input.sourceId ?? null,
        input.convertedFromLeadId ?? null,
        JSON.stringify(input.qualification ?? {}),
        JSON.stringify(input.customFields ?? {}),
        tx.context.userId,
      ],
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
        convertedFromLeadId: input.convertedFromLeadId ?? null,
      },
    });

    return {
      opportunityId,
      stageId: entry.stage_id,
      probability: entry.probability,
    };
  }

  /**
   * The FX rate effective today for a currency.
   *
   * Read with raw SQL rather than by importing the admin module's Drizzle
   * schema, which the boundary rule forbids. INR is the base and needs no row.
   */
  private async rateFor(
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

  async byId(opportunityId: string): Promise<{
    id: string;
    name: string;
    accountId: string;
    stageId: string;
    ownerId: string;
  } | null> {
    const result = await this.db.read('opportunity.byId', async ({ client }) =>
      client.query<{
        id: string;
        name: string;
        account_id: string;
        stage_id: string;
        owner_id: string;
      }>(
        `SELECT id, name, account_id, stage_id, owner_id
           FROM opportunity WHERE id = $1 AND deleted_at IS NULL`,
        [opportunityId],
      ),
    );

    const row = result.rows[0];
    if (!row) return null;
    return {
      id: row.id,
      name: row.name,
      accountId: row.account_id,
      stageId: row.stage_id,
      ownerId: row.owner_id,
    };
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
}
