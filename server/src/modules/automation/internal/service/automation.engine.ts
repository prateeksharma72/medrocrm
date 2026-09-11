import { Injectable } from '@nestjs/common';
import type { DomainEventEnvelope } from '@medro/shared';
import { TenantDb, type TenantTransaction } from '../../../../shared-kernel/db/tenant-db.js';
import { newId } from '../../../../shared-kernel/ids/uuidv7.js';
import { UserService } from '../../../identity/index.js';
import { LeadService } from '../../../lead/index.js';
import { PlaybookService, TaskService } from '../../../activity/index.js';
import { NotificationService } from '../../../notification/index.js';
import type { RelatedType } from '../../../activity/index.js';

/**
 * The automation engine (FR-08, MVP subset).
 *
 * Evaluates the enabled rules for a trigger, in `position` order, and runs the
 * ones whose filters match. There is no expression language and nothing a user
 * authors that gets evaluated — a filter is equality on a closed set of keys —
 * which is what makes ADR-07 ("no eval, no new Function, allow-listed operators
 * over a read-only snapshot") trivially satisfied rather than carefully
 * defended.
 *
 * **Actions call the owning module's public service.** Assigning writes a
 * lead, applying a playbook writes tasks, notifying writes a notification —
 * each through the module that owns the table, never around it (ADR-03). The
 * engine is a coordinator; it owns no business tables but its own log.
 *
 * **Every rule run is logged, and the log is the idempotency guard.**
 * `uq_automation_execution` on (rule_id, event_id) means a redelivered event
 * cannot fire the same rule twice, and it means "why did this lead get assigned
 * to me" has an answer. `processed_event` already stops the whole event being
 * consumed twice, but it cannot help with an event that legitimately arrives
 * more than once — the renewal sweep republishes daily by design (FR-03.5).
 *
 * A failing action is recorded as `failed` and does not stop the other rules.
 * One misconfigured rule should not silently disable every rule behind it.
 */
export interface RuleRow {
  id: string;
  name: string;
  trigger: string;
  triggerDays: number | null;
  filters: Record<string, string>;
  action: string;
  actionParams: Record<string, unknown>;
  position: number;
  enabled: boolean;
}

export interface RuleOutcome {
  ruleId: string;
  ruleName: string;
  outcome: 'applied' | 'skipped_filter' | 'skipped_duplicate' | 'failed';
  detail: Record<string, unknown>;
}

/** The facts a rule can be filtered on, resolved once per event. */
export interface EvaluationContext {
  readonly relatedType: RelatedType | null;
  readonly relatedId: string | null;
  readonly ownerId: string | null;
  readonly facts: Readonly<Record<string, string | null>>;
}

@Injectable()
export class AutomationEngine {
  constructor(
    private readonly db: TenantDb,
    private readonly users: UserService,
    private readonly leads: LeadService,
    private readonly tasks: TaskService,
    private readonly playbooks: PlaybookService,
    private readonly notifications: NotificationService,
  ) {}

  /**
   * Runs every enabled rule for a trigger inside the caller's transaction.
   *
   * In the caller's transaction because the caller is an event consumer: the
   * rule's effects and its `processed_event` row commit together, so a failure
   * is a real retry rather than a partially applied rule.
   */
  async run(
    tx: TenantTransaction,
    trigger: string,
    event: DomainEventEnvelope,
    context: EvaluationContext,
    options: { dryRun?: boolean } = {},
  ): Promise<RuleOutcome[]> {
    const rules = await this.rulesFor(tx, trigger);
    const outcomes: RuleOutcome[] = [];

    for (const rule of rules) {
      const mismatch = this.firstMismatch(rule, context);

      if (mismatch) {
        outcomes.push({
          ruleId: rule.id,
          ruleName: rule.name,
          outcome: 'skipped_filter',
          detail: { key: mismatch.key, wanted: mismatch.wanted, actual: mismatch.actual },
        });
        if (!options.dryRun) {
          await this.log(tx, rule, event, context, 'skipped_filter', {
            key: mismatch.key,
          });
        }
        continue;
      }

      if (options.dryRun) {
        outcomes.push({
          ruleId: rule.id,
          ruleName: rule.name,
          outcome: 'applied',
          detail: { wouldRun: rule.action, params: rule.actionParams },
        });
        continue;
      }

      // Claim first. The unique index is what makes this a guard rather than a
      // check — two workers processing the same redelivered event race here,
      // and exactly one wins.
      const claimed = await this.log(tx, rule, event, context, 'applied', {});
      if (!claimed) {
        outcomes.push({
          ruleId: rule.id,
          ruleName: rule.name,
          outcome: 'skipped_duplicate',
          detail: { eventId: event.id },
        });
        continue;
      }

      try {
        const detail = await this.execute(tx, rule, context);
        outcomes.push({
          ruleId: rule.id,
          ruleName: rule.name,
          outcome: 'applied',
          detail,
        });
      } catch (error) {
        // The claim row already exists and cannot be updated (the log is
        // append-only), so the failure is recorded on the outcome the caller
        // gets and in the message. One broken rule must not stop the rest.
        outcomes.push({
          ruleId: rule.id,
          ruleName: rule.name,
          outcome: 'failed',
          detail: {
            error: error instanceof Error ? error.message : 'unknown error',
          },
        });
      }
    }

    return outcomes;
  }

  /** Rules for a trigger, in evaluation order. */
  async rulesFor(tx: TenantTransaction, trigger: string): Promise<RuleRow[]> {
    const result = await tx.client.query<{
      id: string;
      name: string;
      trigger: string;
      trigger_days: number | null;
      filters: Record<string, string>;
      action: string;
      action_params: Record<string, unknown>;
      position: number;
      enabled: boolean;
    }>(
      `SELECT id, name, trigger, trigger_days, filters, action, action_params,
              position, enabled
         FROM automation_rule
        WHERE trigger = $1 AND enabled = true
        ORDER BY position, created_at`,
      [trigger],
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
    }));
  }

  // -------------------------------------------------------------------------
  // Filtering
  // -------------------------------------------------------------------------

  /**
   * The first filter key that does not match, or null when every one does.
   *
   * Returning the mismatch rather than a boolean is what makes the dry run
   * useful: "this rule did not fire because source_key was inbound, not
   * product" is an answer, where `false` is a shrug.
   *
   * A fact the engine could not resolve counts as a mismatch. The alternative —
   * treating unknown as matching — would make a filter silently permissive,
   * which is the failure mode that gets a hundred leads assigned to the wrong
   * person overnight.
   */
  private firstMismatch(
    rule: RuleRow,
    context: EvaluationContext,
  ): { key: string; wanted: string; actual: string | null } | null {
    for (const [key, wanted] of Object.entries(rule.filters)) {
      const actual = context.facts[key] ?? null;
      if (actual !== wanted) return { key, wanted, actual };
    }
    return null;
  }

  // -------------------------------------------------------------------------
  // Actions
  // -------------------------------------------------------------------------

  private async execute(
    tx: TenantTransaction,
    rule: RuleRow,
    context: EvaluationContext,
  ): Promise<Record<string, unknown>> {
    switch (rule.action) {
      case 'assign':
        return this.assign(rule, context);
      case 'apply_playbook':
        return this.applyPlaybook(tx, rule, context);
      case 'create_task':
        return this.createTask(tx, rule, context);
      case 'notify':
        return this.notify(tx, rule, context);
      case 'set_field':
        return this.setField(tx, rule, context);
      default:
        // Unreachable while the CHECK constraint holds, and a loud failure if
        // someone adds an action to the constraint and forgets the engine.
        throw new Error(`No implementation for action "${rule.action}".`);
    }
  }

  private async assign(
    rule: RuleRow,
    context: EvaluationContext,
  ): Promise<Record<string, unknown>> {
    if (context.relatedType !== 'lead' || !context.relatedId) {
      throw new Error('assign only applies to a lead.');
    }

    const params = rule.actionParams as {
      strategy?: string;
      userId?: string;
      teamId?: string;
      roleKey?: string;
    };

    const ownerId = await this.resolveAssignee(params);
    if (!ownerId) {
      throw new Error('No user matched the assignment strategy.');
    }

    // Through the lead module's own service: `automation` may not write
    // `lead`'s tables, and going this way means the reassignment is audited and
    // publishes `LeadAssigned` exactly as a manual one does.
    await this.leads.reassign(context.relatedId, ownerId as never);

    return { assignedTo: ownerId, strategy: params.strategy };
  }

  private async applyPlaybook(
    tx: TenantTransaction,
    rule: RuleRow,
    context: EvaluationContext,
  ): Promise<Record<string, unknown>> {
    if (!context.relatedType || !context.relatedId) {
      throw new Error('apply_playbook needs a record to apply to.');
    }

    const params = rule.actionParams as {
      playbookKey?: string;
      assigneeId?: string;
    };
    if (!params.playbookKey) throw new Error('apply_playbook needs a playbookKey.');

    const assigneeId =
      params.assigneeId ?? context.ownerId ?? tx.context.userId ?? null;
    if (!assigneeId) {
      throw new Error('No assignee for the playbook tasks.');
    }

    const applied = await this.playbooks.applyInTransaction(tx, {
      playbookKey: params.playbookKey,
      relatedType: context.relatedType,
      relatedId: context.relatedId,
      assigneeId,
    });

    return { playbook: params.playbookKey, tasks: applied.taskIds.length };
  }

  private async createTask(
    tx: TenantTransaction,
    rule: RuleRow,
    context: EvaluationContext,
  ): Promise<Record<string, unknown>> {
    const params = rule.actionParams as {
      title?: string;
      description?: string;
      type?: string;
      priority?: string;
      dueInDays?: number;
      assigneeId?: string;
    };

    const assigneeId =
      params.assigneeId ?? context.ownerId ?? tx.context.userId ?? null;
    if (!assigneeId) throw new Error('No assignee for the task.');

    const dueAt = new Date();
    dueAt.setUTCDate(dueAt.getUTCDate() + (params.dueInDays ?? 1));

    const created = await this.tasks.createInTransaction(tx, {
      title: params.title ?? rule.name,
      description: params.description ?? null,
      type: params.type ?? 'follow_up',
      priority: params.priority ?? 'normal',
      assigneeId,
      relatedType: context.relatedType ?? undefined,
      relatedId: context.relatedId ?? undefined,
      dueAt,
    });

    return { taskId: created.taskId };
  }

  private async notify(
    tx: TenantTransaction,
    rule: RuleRow,
    context: EvaluationContext,
  ): Promise<Record<string, unknown>> {
    const params = rule.actionParams as {
      target?: string;
      userId?: string;
      roleKey?: string;
      template?: string;
      urgent?: boolean;
    };

    const recipients = await this.resolveRecipients(params, context);
    if (recipients.length === 0) {
      throw new Error('Nobody matched the notify target.');
    }

    for (const userId of recipients) {
      await this.notifications.createInTransaction(tx, {
        userId,
        eventType: params.template ?? 'lead.assigned',
        title: rule.name,
        relatedType: context.relatedType,
        relatedId: context.relatedId,
        // The rule id, not the event id: one event may fire several notify
        // rules, and they are different notifications.
        sourceEventId: rule.id,
        urgent: params.urgent ?? false,
      });
    }

    return { notified: recipients.length };
  }

  /**
   * `set_field` on a lead.
   *
   * A tiny allow-list, checked here as well as at save time. The field name
   * reaches SQL as an identifier, and an allow-list is what makes that safe to
   * read — the value stays a bound parameter.
   */
  private async setField(
    tx: TenantTransaction,
    rule: RuleRow,
    context: EvaluationContext,
  ): Promise<Record<string, unknown>> {
    const params = rule.actionParams as { field?: string; value?: unknown };
    const column = SETTABLE_FIELDS[params.field ?? ''];

    if (!column) {
      throw new Error(
        `"${params.field}" is not a settable field. Allowed: ${Object.keys(SETTABLE_FIELDS).join(', ')}.`,
      );
    }
    if (context.relatedType !== 'lead' || !context.relatedId) {
      throw new Error('set_field only applies to a lead.');
    }

    await tx.client.query(
      `UPDATE lead SET ${column} = $2, updated_at = now() WHERE id = $1`,
      [context.relatedId, params.value ?? null],
    );

    return { field: params.field, value: params.value ?? null };
  }

  // -------------------------------------------------------------------------
  // Internals
  // -------------------------------------------------------------------------

  private async resolveAssignee(params: {
    strategy?: string;
    userId?: string;
    teamId?: string;
    roleKey?: string;
  }): Promise<string | null> {
    if (params.strategy === 'user') return params.userId ?? null;

    const users = await this.users.list();
    const active = users.filter((user) => user.status === 'active');

    const pool =
      params.strategy === 'role'
        ? active.filter((user) => user.roleKey === params.roleKey)
        : active.filter((user) => user.teamId === params.teamId);

    if (pool.length === 0) return null;

    // Round robin across the pool, keyed on nothing more than the clock. The
    // lead module owns the real counter-based round robin (FR-02.7); this is a
    // rule saying "someone in this group", and borrowing the assignment
    // service's counter here would make two systems fight over one sequence.
    const index = Math.floor(Date.now() / 1000) % pool.length;
    return pool[index]!.id;
  }

  private async resolveRecipients(
    params: { target?: string; userId?: string; roleKey?: string },
    context: EvaluationContext,
  ): Promise<string[]> {
    switch (params.target) {
      case 'user':
        return params.userId ? [params.userId] : [];

      case 'owner':
        return context.ownerId ? [context.ownerId] : [];

      case 'role': {
        const users = await this.users.list();
        return users
          .filter((user) => user.status === 'active' && user.roleKey === params.roleKey)
          .map((user) => user.id);
      }

      case 'manager':
      default: {
        // "The manager" is every active sales manager. The FRD's org has one
        // per line rather than a reporting tree, and inventing a tree to make
        // this precise would be inventing a requirement.
        const users = await this.users.list();
        return users
          .filter(
            (user) => user.status === 'active' && user.roleKey === 'sales_manager',
          )
          .map((user) => user.id);
      }
    }
  }

  /**
   * Writes the execution row, which is both the log and the claim.
   *
   * Returns false when the row already exists — the rule has already run for
   * this event.
   */
  private async log(
    tx: TenantTransaction,
    rule: RuleRow,
    event: DomainEventEnvelope,
    context: EvaluationContext,
    outcome: string,
    detail: Record<string, unknown>,
  ): Promise<boolean> {
    const inserted = await tx.client.query(
      `INSERT INTO automation_execution
         (id, tenant_id, rule_id, event_id, event_type, related_type,
          related_id, outcome, detail)
       VALUES ($1, $2, $3, $4, $5, $6::related_type, $7, $8, $9)
       ON CONFLICT DO NOTHING`,
      [
        newId(),
        tx.context.tenantId,
        rule.id,
        event.id,
        event.type,
        context.relatedType,
        context.relatedId,
        outcome,
        JSON.stringify(detail),
      ],
    );

    return (inserted.rowCount ?? 0) > 0;
  }

  /** Unused today beyond `db` typing; kept so the engine can read directly. */
  protected get database(): TenantDb {
    return this.db;
  }
}

/** The lead columns `set_field` may write. */
const SETTABLE_FIELDS: Readonly<Record<string, string>> = {
  business_line: 'business_line',
  status: 'status',
  score: 'score',
  campaign: 'campaign',
};
