import { Injectable } from '@nestjs/common';
import type { DomainEventEnvelope } from '@medro/shared';
import { AuditWriter } from '../../../../shared-kernel/audit/audit.writer.js';
import { TenantDb } from '../../../../shared-kernel/db/tenant-db.js';
import { NotFoundError, ValidationError } from '../../../../shared-kernel/errors/problem.js';
import { newId, type Uuid } from '../../../../shared-kernel/ids/uuidv7.js';
import type { SecurityPrincipal } from '../../../../shared-kernel/security/principal.js';
import { AccessService } from '../../../identity/index.js';
import {
  ACTION_PARAM_SCHEMAS,
  type AutomationAction,
  type CreateRuleRequest,
  type UpdateRuleRequest,
} from '../../dto/automation.dto.js';
import { AutomationEngine, type EvaluationContext, type RuleOutcome } from './automation.engine.js';

/**
 * Rule administration and the dry run (FR-08, FR-16.1).
 *
 * The dry run is the part worth having. A rule that assigns leads is a rule
 * nobody wants to test in production, and "which rules would fire for this
 * event, and why not the others" is the only question an admin actually has.
 * It runs the real evaluation path with `dryRun`, so what it reports is what
 * would happen rather than a second implementation that might disagree.
 */
export interface RuleDetail {
  id: string;
  name: string;
  trigger: string;
  triggerDays: number | null;
  filters: Record<string, string>;
  action: string;
  actionParams: Record<string, unknown>;
  position: number;
  enabled: boolean;
  isSystem: boolean;
}

@Injectable()
export class AutomationService {
  constructor(
    private readonly db: TenantDb,
    private readonly audit: AuditWriter,
    private readonly access: AccessService,
    private readonly engine: AutomationEngine,
  ) {}

  async list(principal: SecurityPrincipal): Promise<RuleDetail[]> {
    this.access.requirePermission(principal, 'pipeline.configure');

    const result = await this.db.read('automation.list', async ({ client }) =>
      client.query<{
        id: string;
        name: string;
        trigger: string;
        trigger_days: number | null;
        filters: Record<string, string>;
        action: string;
        action_params: Record<string, unknown>;
        position: number;
        enabled: boolean;
        is_system: boolean;
      }>(
        `SELECT id, name, trigger, trigger_days, filters, action, action_params,
                position, enabled, is_system
           FROM automation_rule
          ORDER BY trigger, position, created_at`,
      ),
    );

    return result.rows.map((row) => ({
      id: row.id,
      name: row.name,
      trigger: row.trigger,
      triggerDays: row.trigger_days,
      filters: row.filters ?? {},
      action: row.action,
      actionParams: row.action_params ?? {},
      position: row.position,
      enabled: row.enabled,
      isSystem: row.is_system,
    }));
  }

  async create(
    principal: SecurityPrincipal,
    input: CreateRuleRequest,
  ): Promise<{ ruleId: Uuid }> {
    this.access.requirePermission(principal, 'pipeline.configure');
    this.assertActionParams(input.action, input.actionParams);

    return this.db.transaction('automation.create', async (tx) => {
      const ruleId = newId();

      await tx.client.query(
        `INSERT INTO automation_rule
           (id, tenant_id, name, position, enabled, trigger, trigger_days,
            filters, action, action_params, created_at, created_by,
            updated_at, updated_by)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, now(), $11, now(), $11)`,
        [
          ruleId,
          tx.context.tenantId,
          input.name,
          input.position ?? 0,
          input.enabled ?? true,
          input.trigger,
          input.triggerDays ?? null,
          JSON.stringify(input.filters ?? {}),
          input.action,
          JSON.stringify(input.actionParams),
          principal.userId,
        ],
      );

      await this.audit.write(tx, {
        action: 'create',
        objectType: 'automation_rule',
        objectId: ruleId,
        after: { name: input.name, trigger: input.trigger, action: input.action },
      });

      return { ruleId };
    });
  }

  async update(
    principal: SecurityPrincipal,
    ruleId: string,
    patch: UpdateRuleRequest,
  ): Promise<void> {
    this.access.requirePermission(principal, 'pipeline.configure');

    await this.db.transaction('automation.update', async (tx) => {
      const before = await tx.client.query<{
        name: string;
        enabled: boolean;
        action: string;
      }>(`SELECT name, enabled, action FROM automation_rule WHERE id = $1`, [ruleId]);

      const existing = before.rows[0];
      if (!existing) throw new NotFoundError('Automation rule', ruleId);

      if (patch.actionParams) {
        this.assertActionParams(existing.action as AutomationAction, patch.actionParams);
      }

      const assignments: string[] = [];
      const values: unknown[] = [];
      const set = (column: string, value: unknown): void => {
        values.push(value);
        assignments.push(`${column} = $${values.length}`);
      };

      if (patch.name !== undefined) set('name', patch.name);
      if (patch.position !== undefined) set('position', patch.position);
      if (patch.enabled !== undefined) set('enabled', patch.enabled);
      if (patch.triggerDays !== undefined) set('trigger_days', patch.triggerDays);
      if (patch.filters !== undefined) set('filters', JSON.stringify(patch.filters));
      if (patch.actionParams !== undefined)
        set('action_params', JSON.stringify(patch.actionParams));

      if (assignments.length === 0) return;

      values.push(principal.userId);
      assignments.push(`updated_by = $${values.length}`);
      values.push(ruleId);

      await tx.client.query(
        `UPDATE automation_rule SET ${assignments.join(', ')}, updated_at = now()
          WHERE id = $${values.length}`,
        values,
      );

      await this.audit.writeDiff(tx, {
        objectType: 'automation_rule',
        objectId: ruleId,
        before: existing as unknown as Record<string, unknown>,
        after: { ...existing, ...patch } as Record<string, unknown>,
      });
    });
  }

  /**
   * What would happen, without anything happening.
   *
   * Runs the real evaluation with `dryRun`, inside a transaction that is rolled
   * back — so a bug that made the engine write anything under dry run is
   * contained rather than discovered in production.
   */
  async dryRun(
    principal: SecurityPrincipal,
    input: { trigger: string; payload: Record<string, unknown> },
  ): Promise<RuleOutcome[]> {
    this.access.requirePermission(principal, 'pipeline.configure');

    const event: DomainEventEnvelope = {
      id: newId(),
      type: `dry-run.${input.trigger}`,
      occurredAt: new Date().toISOString(),
      tenantId: principal.tenantId,
      aggregateType: 'dry-run',
      aggregateId: newId(),
      actorId: principal.userId,
      correlationId: newId(),
      causationId: null,
      payload: input.payload,
    };

    const context: EvaluationContext = {
      relatedType: (input.payload.relatedType as EvaluationContext['relatedType']) ?? null,
      relatedId: (input.payload.relatedId as string | undefined) ?? null,
      ownerId: (input.payload.ownerId as string | undefined) ?? null,
      facts: Object.fromEntries(
        Object.entries(input.payload)
          .filter(([, value]) => typeof value === 'string' || value === null)
          .map(([key, value]) => [key, value as string | null]),
      ),
    };

    return this.db.transaction('automation.dryRun', async (tx) =>
      this.engine.run(tx, input.trigger, event, context, { dryRun: true }),
    );
  }

  /** The execution log (FR-08.3), newest first. */
  async executions(
    principal: SecurityPrincipal,
    options: { ruleId?: string | undefined; relatedId?: string | undefined; limit?: number | undefined } = {},
  ): Promise<
    Array<{
      id: string;
      ruleId: string;
      ruleName: string;
      eventType: string;
      relatedType: string | null;
      relatedId: string | null;
      outcome: string;
      detail: Record<string, unknown>;
      ranAt: Date;
    }>
  > {
    this.access.requirePermission(principal, 'audit.read');

    const result = await this.db.read('automation.executions', async ({ client }) =>
      client.query<{
        id: string;
        rule_id: string;
        rule_name: string;
        event_type: string;
        related_type: string | null;
        related_id: string | null;
        outcome: string;
        detail: Record<string, unknown>;
        ran_at: Date;
      }>(
        `SELECT e.id, e.rule_id, r.name AS rule_name, e.event_type,
                e.related_type::text, e.related_id, e.outcome, e.detail, e.ran_at
           FROM automation_execution e
           JOIN automation_rule r ON r.id = e.rule_id
          WHERE ($1::uuid IS NULL OR e.rule_id = $1)
            AND ($2::uuid IS NULL OR e.related_id = $2)
          ORDER BY e.ran_at DESC
          LIMIT $3`,
        [options.ruleId ?? null, options.relatedId ?? null, Math.min(options.limit ?? 100, 500)],
      ),
    );

    return result.rows.map((row) => ({
      id: row.id,
      ruleId: row.rule_id,
      ruleName: row.rule_name,
      eventType: row.event_type,
      relatedType: row.related_type,
      relatedId: row.related_id,
      outcome: row.outcome,
      detail: row.detail,
      ranAt: row.ran_at,
    }));
  }

  /**
   * Validates the action parameters against that action's schema.
   *
   * At save time, not at fire time. A rule whose parameters are wrong fails
   * silently in the middle of the night otherwise, and the admin who saved it
   * is not the person who finds out.
   */
  private assertActionParams(
    action: AutomationAction,
    params: Record<string, unknown>,
  ): void {
    const schema = ACTION_PARAM_SCHEMAS[action];
    const parsed = schema.safeParse(params);

    if (!parsed.success) {
      throw new ValidationError(
        parsed.error.issues.map((issue) => ({
          field: `actionParams.${issue.path.join('.')}`,
          code: 'invalid_action_params',
          detail: issue.message,
        })),
      );
    }
  }
}
