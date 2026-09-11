import { Inject, Injectable, Optional } from '@nestjs/common';
import { DomainEventType } from '@medro/shared';
import { AuditWriter } from '../../../../shared-kernel/audit/audit.writer.js';
import { TenantDb, type TenantTransaction } from '../../../../shared-kernel/db/tenant-db.js';
import { ConflictError, NotFoundError, ValidationError } from '../../../../shared-kernel/errors/problem.js';
import { newId, type Uuid } from '../../../../shared-kernel/ids/uuidv7.js';
import { publish } from '../../../../shared-kernel/outbox/publish.js';
import type { SecurityPrincipal } from '../../../../shared-kernel/security/principal.js';
import { AccessService } from '../../../identity/index.js';
import { ContactService } from '../../../account/index.js';
import {
  MEDROWORKS_ONBOARDING,
  TASK_CREATOR,
  type TaskCreator,
  type TaskRequest,
} from '../../dto/task-port.contract.js';
import {
  forecastCategoryFor,
  missingForStage,
  type DealState,
  type MissingItem,
  type StageDefinition,
} from '../domain/stage-rules.js';

/**
 * Stage moves and closing (FR-04.1, FR-04.3, FR-04.5, FR-04.9).
 *
 * A move is refused with the full list of what is missing, never with the first
 * problem found — FR-04.1 says "rejected with the list of missing items", and a
 * UI that reveals one blocker at a time makes a drag-and-drop board an
 * exercise in guessing.
 *
 * Everything a move does happens in one transaction: the row, the history entry
 * and the event. A stage history that could be missing its row would make every
 * velocity number a guess (FR-09.2), and the handoff summary in particular has
 * to be as durable as the close it describes.
 */
export interface MoveResult {
  readonly moved: boolean;
  readonly missing?: readonly MissingItem[] | undefined;
  readonly stageId?: string | undefined;
  readonly status?: string | undefined;
  readonly handoff?: Record<string, unknown> | null | undefined;
}

export interface MoveStageInput {
  readonly stageKey: string;
  readonly checklistConfirmed?: readonly string[] | undefined;
  readonly lossReasonId?: string | null | undefined;
  readonly competitorId?: string | null | undefined;
  readonly competitor?: string | null | undefined;
  readonly poNumber?: string | null | undefined;
  readonly signedDocumentId?: string | null | undefined;
}

@Injectable()
export class StageService {
  constructor(
    private readonly db: TenantDb,
    private readonly audit: AuditWriter,
    private readonly access: AccessService,
    private readonly contacts: ContactService,
    @Optional() @Inject(TASK_CREATOR) private readonly tasks?: TaskCreator,
  ) {}

  /**
   * Moves a deal to another stage in the same pipeline.
   *
   * The pipeline is not a parameter: a deal belongs to one pipeline and the
   * target stage is named by key within it. Moving a deal between pipelines is
   * a different operation with different consequences for the board, and the
   * database trigger refuses it outright.
   */
  async move(
    principal: SecurityPrincipal,
    opportunityId: string,
    input: MoveStageInput,
  ): Promise<MoveResult> {
    this.access.requirePermission(principal, 'deal.write');

    return this.db.transaction('opportunity.moveStage', async (tx) => {
      const deal = await this.loadDeal(tx, opportunityId);
      if (!deal) throw new NotFoundError('Opportunity', opportunityId);

      this.access.assertRecordVisible(principal, 'deal.write', {
        ownerId: deal.ownerId,
        ownerTeamId: deal.ownerTeamId,
      });

      if (deal.status !== 'open') {
        // Reopening a closed deal is a deliberate, audited act elsewhere; a
        // drag on the board must not do it silently.
        throw new ConflictError(
          'This deal is closed. Reopen it before moving it to another stage.',
        );
      }

      const target = await this.stageByKey(tx, deal.pipelineId, input.stageKey);
      if (!target) {
        throw new ValidationError([
          {
            field: 'stageKey',
            code: 'unknown_stage',
            detail: `"${input.stageKey}" is not a stage of this deal's pipeline.`,
          },
        ]);
      }

      if (target.id === deal.stageId) {
        return { moved: false, missing: [], stageId: deal.stageId, status: deal.status };
      }

      // The close evidence supplied with the move counts towards the check: a
      // user who types the PO number into the close dialog has satisfied the
      // requirement, and making them save it first would be two round trips
      // for one decision.
      const state: DealState = {
        amount: Number(deal.amount),
        expectedClose: deal.expectedClose,
        lossReasonId: input.lossReasonId ?? deal.lossReasonId,
        competitorId: input.competitorId ?? deal.competitorId,
        competitor: input.competitor ?? deal.competitor,
        poNumber: input.poNumber ?? deal.poNumber,
        signedDocumentId: input.signedDocumentId ?? deal.signedDocumentId,
        customFields: deal.customFields,
      };

      const missing = missingForStage(
        target,
        state,
        input.checklistConfirmed ?? [],
      );
      if (missing.length > 0) {
        return { moved: false, missing };
      }

      const status =
        target.kind === 'won' ? 'won' : target.kind === 'lost' ? 'lost' : 'open';

      await tx.client.query(
        `UPDATE opportunity
            SET stage_id = $2,
                stage_entered_at = now(),
                status = $3::opp_status,
                probability = CASE WHEN probability_overridden THEN probability
                                   ELSE $4 END,
                forecast_category = CASE WHEN forecast_overridden
                                         THEN forecast_category
                                         ELSE $5::forecast_cat END,
                loss_reason_id = coalesce($6, loss_reason_id),
                competitor_id = coalesce($7, competitor_id),
                competitor = coalesce($8, competitor),
                po_number = coalesce($9, po_number),
                signed_document_id = coalesce($10, signed_document_id),
                won_at = CASE WHEN $3 = 'won' THEN now() ELSE won_at END,
                lost_at = CASE WHEN $3 = 'lost' THEN now() ELSE lost_at END,
                closed_by = CASE WHEN $3 <> 'open' THEN $11::uuid ELSE closed_by END,
                updated_at = now(),
                updated_by = $11
          WHERE id = $1`,
        [
          opportunityId,
          target.id,
          status,
          target.probability,
          forecastCategoryFor(target),
          input.lossReasonId ?? null,
          input.competitorId ?? null,
          input.competitor ?? null,
          input.poNumber ?? null,
          input.signedDocumentId ?? null,
          principal.userId,
        ],
      );

      await this.recordHistory(tx, {
        opportunityId,
        fromStageId: deal.stageId,
        toStageId: target.id,
        stageEnteredAt: deal.stageEnteredAt,
        userId: principal.userId,
      });

      await this.audit.write(tx, {
        action: 'update',
        objectType: 'opportunity',
        objectId: opportunityId,
        before: { stageId: deal.stageId, status: deal.status },
        after: { stageId: target.id, stage: target.key, status },
      });

      await publish(tx, {
        type: DomainEventType.StageChanged,
        aggregateType: 'opportunity',
        aggregateId: opportunityId as Uuid,
        payload: {
          opportunityId,
          accountId: deal.accountId,
          fromStageId: deal.stageId,
          toStageId: target.id,
          toStageKey: target.key,
          status,
          ownerId: deal.ownerId,
        },
      });

      let handoff: Record<string, unknown> | null = null;

      if (status !== 'open') {
        handoff = await this.onClose(tx, {
          opportunityId,
          accountId: deal.accountId,
          ownerId: deal.ownerId,
          pipelineKey: deal.pipelineKey,
          status,
          amountBase: deal.amountBase,
          currency: deal.currency,
          name: deal.name,
        });
      }

      return { moved: true, stageId: target.id, status, handoff };
    });
  }

  /**
   * What a move to this stage would require, without attempting it.
   *
   * The board asks this before it allows a drag, so a card that cannot move
   * says why on hover rather than snapping back after a failed request.
   */
  async requirementsFor(
    principal: SecurityPrincipal,
    opportunityId: string,
    stageKey: string,
  ): Promise<{ stage: string; missing: MissingItem[] }> {
    this.access.requirePermission(principal, 'deal.read');

    return this.db.transaction('opportunity.stageRequirements', async (tx) => {
      const deal = await this.loadDeal(tx, opportunityId);
      if (!deal) throw new NotFoundError('Opportunity', opportunityId);
      this.access.assertRecordVisible(principal, 'deal.read', {
        ownerId: deal.ownerId,
        ownerTeamId: deal.ownerTeamId,
      });

      const target = await this.stageByKey(tx, deal.pipelineId, stageKey);
      if (!target) throw new NotFoundError('Stage', stageKey);

      return {
        stage: target.name,
        missing: missingForStage(
          target,
          {
            amount: Number(deal.amount),
            expectedClose: deal.expectedClose,
            lossReasonId: deal.lossReasonId,
            competitorId: deal.competitorId,
            competitor: deal.competitor,
            poNumber: deal.poNumber,
            signedDocumentId: deal.signedDocumentId,
            customFields: deal.customFields,
          },
          [],
        ),
      };
    });
  }

  /** The move history of one deal (FR-04.3, FR-09.2). */
  async historyFor(
    principal: SecurityPrincipal,
    opportunityId: string,
  ): Promise<
    Array<{ from: string | null; to: string; hours: number | null; at: Date }>
  > {
    this.access.requirePermission(principal, 'deal.read');

    const result = await this.db.read('opportunity.history', async ({ client }) =>
      client.query<{
        from_name: string | null;
        to_name: string;
        hours: string | null;
        changed_at: Date;
      }>(
        `SELECT f.name AS from_name, t.name AS to_name,
                h.hours_in_from_stage::text AS hours, h.changed_at
           FROM opportunity_stage_history h
           LEFT JOIN stage f ON f.id = h.from_stage_id
           JOIN stage t ON t.id = h.to_stage_id
          WHERE h.opportunity_id = $1
          ORDER BY h.changed_at ASC`,
        [opportunityId],
      ),
    );

    return result.rows.map((row) => ({
      from: row.from_name,
      to: row.to_name,
      hours: row.hours === null ? null : Number(row.hours),
      at: row.changed_at,
    }));
  }

  // -------------------------------------------------------------------------
  // Close handling
  // -------------------------------------------------------------------------

  /**
   * FR-04.5's event and FR-04.9's handoff.
   *
   * The summary is built and stored at close rather than rendered on demand: it
   * is a record of what was handed over, and re-deriving it later from a deal
   * whose line items have since changed would quietly rewrite history.
   */
  private async onClose(
    tx: TenantTransaction,
    deal: {
      opportunityId: string;
      accountId: string;
      ownerId: string;
      pipelineKey: string;
      status: string;
      amountBase: string;
      currency: string;
      name: string;
    },
  ): Promise<Record<string, unknown> | null> {
    await publish(tx, {
      type: DomainEventType.OpportunityClosed,
      aggregateType: 'opportunity',
      aggregateId: deal.opportunityId as Uuid,
      payload: {
        opportunityId: deal.opportunityId,
        accountId: deal.accountId,
        ownerId: deal.ownerId,
        status: deal.status,
        amountBase: Number(deal.amountBase),
        pipelineKey: deal.pipelineKey,
      },
    });

    if (deal.status !== 'won') return null;

    const [lineItems, contacts] = await Promise.all([
      tx.client.query<{
        description: string;
        quantity: string;
        unit_rate: string;
        line_total: string;
      }>(
        `SELECT description, quantity::text, unit_rate::text, line_total::text
           FROM opportunity_line_item
          WHERE opportunity_id = $1 ORDER BY position`,
        [deal.opportunityId],
      ),
      // Through the account module's public service: `opportunity_contact_role`
      // is its table, and reading it directly here is the cross-module read
      // ADR-03 forbids.
      this.contacts.contactRolesFor(deal.opportunityId),
    ]);

    const summary: Record<string, unknown> = {
      generatedAt: new Date().toISOString(),
      deal: { id: deal.opportunityId, name: deal.name, pipeline: deal.pipelineKey },
      commercials: {
        amountBase: deal.amountBase,
        currency: deal.currency,
        lineItems: lineItems.rows,
      },
      contacts,
      attachments: [],
      onboardingTasks: [] as unknown[],
    };

    // FR-04.9: the MedroWorks pipeline gets an onboarding task set. Services
    // deals do not — their kickoff is a scoping engagement, not a tenant setup.
    if (deal.pipelineKey === 'medroworks') {
      const requests: TaskRequest[] = MEDROWORKS_ONBOARDING.map((template) => ({
        ...template,
        assigneeId: deal.ownerId,
        relatedType: 'opportunity' as const,
        relatedId: deal.opportunityId,
      }));

      // The port, not the `task` table: tasks belong to `activity` (FR-05.4),
      // which arrives on Day 4. Until it binds an implementation the requested
      // set is recorded on the summary, so nothing is lost in the meantime.
      const created = (await this.tasks?.createTasks(requests)) ?? [];
      summary.onboardingTasks = requests.map((request, index) => ({
        ...request,
        taskId: created[index] ?? null,
      }));
    }

    await tx.client.query(
      `UPDATE opportunity SET handoff_summary = $2 WHERE id = $1`,
      [deal.opportunityId, JSON.stringify(summary)],
    );

    return summary;
  }

  private async recordHistory(
    tx: TenantTransaction,
    move: {
      opportunityId: string;
      fromStageId: string;
      toStageId: string;
      stageEnteredAt: Date;
      userId: string;
    },
  ): Promise<void> {
    // Computed at write time so no reader needs a window function, and in hours
    // because a deal can cross three stages in an afternoon.
    const hours =
      (Date.now() - move.stageEnteredAt.getTime()) / 3_600_000;

    await tx.client.query(
      `INSERT INTO opportunity_stage_history
         (id, tenant_id, opportunity_id, from_stage_id, to_stage_id,
          hours_in_from_stage, changed_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7)`,
      [
        newId(),
        tx.context.tenantId,
        move.opportunityId,
        move.fromStageId,
        move.toStageId,
        hours.toFixed(2),
        move.userId,
      ],
    );
  }

  private async stageByKey(
    tx: TenantTransaction,
    pipelineId: string,
    key: string,
  ): Promise<StageDefinition | null> {
    const result = await tx.client.query<{
      id: string;
      key: string;
      name: string;
      probability: number;
      kind: string;
      required_fields: string[];
      checklist: string[];
      stagnation_days: number | null;
    }>(
      `SELECT id, key, name, probability, kind, required_fields, checklist,
              stagnation_days
         FROM stage
        WHERE pipeline_id = $1 AND key = $2 AND deleted_at IS NULL`,
      [pipelineId, key],
    );

    const row = result.rows[0];
    if (!row) return null;

    return {
      id: row.id,
      key: row.key,
      name: row.name,
      probability: row.probability,
      kind: row.kind as StageDefinition['kind'],
      requiredFields: row.required_fields ?? [],
      checklist: Array.isArray(row.checklist) ? row.checklist : [],
      stagnationDays: row.stagnation_days,
    };
  }

  private async loadDeal(
    tx: TenantTransaction,
    opportunityId: string,
  ): Promise<{
    ownerId: string;
    ownerTeamId: string | null;
    accountId: string;
    pipelineId: string;
    pipelineKey: string;
    stageId: string;
    stageEnteredAt: Date;
    status: string;
    name: string;
    amount: string;
    amountBase: string;
    currency: string;
    expectedClose: string | null;
    lossReasonId: string | null;
    competitorId: string | null;
    competitor: string | null;
    poNumber: string | null;
    signedDocumentId: string | null;
    customFields: Record<string, unknown>;
  } | null> {
    // FOR UPDATE: two people dragging the same card at once must not both pass
    // the gate and both write a history row.
    const result = await tx.client.query<Record<string, unknown>>(
      `SELECT o.owner_id, o.owner_team_id, o.account_id, o.pipeline_id,
              p.key AS pipeline_key, o.stage_id, o.stage_entered_at, o.status,
              o.name, o.amount::text AS amount, o.amount_base::text AS amount_base,
              o.currency, o.expected_close::text AS expected_close,
              o.loss_reason_id, o.competitor_id, o.competitor, o.po_number,
              o.signed_document_id, o.custom_fields
         FROM opportunity o
         JOIN pipeline p ON p.id = o.pipeline_id
        WHERE o.id = $1 AND o.deleted_at IS NULL
        FOR UPDATE OF o`,
      [opportunityId],
    );

    const row = result.rows[0];
    if (!row) return null;

    return {
      ownerId: row.owner_id as string,
      ownerTeamId: (row.owner_team_id as string | null) ?? null,
      accountId: row.account_id as string,
      pipelineId: row.pipeline_id as string,
      pipelineKey: row.pipeline_key as string,
      stageId: row.stage_id as string,
      stageEnteredAt: row.stage_entered_at as Date,
      status: row.status as string,
      name: row.name as string,
      amount: row.amount as string,
      amountBase: row.amount_base as string,
      currency: row.currency as string,
      expectedClose: (row.expected_close as string | null) ?? null,
      lossReasonId: (row.loss_reason_id as string | null) ?? null,
      competitorId: (row.competitor_id as string | null) ?? null,
      competitor: (row.competitor as string | null) ?? null,
      poNumber: (row.po_number as string | null) ?? null,
      signedDocumentId: (row.signed_document_id as string | null) ?? null,
      customFields: (row.custom_fields as Record<string, unknown>) ?? {},
    };
  }
}
