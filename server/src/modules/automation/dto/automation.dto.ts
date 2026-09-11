import { z } from 'zod';

/**
 * Automation rule contracts (FR-08, MVP subset).
 *
 * CLAUDE.md cuts the visual workflow builder, so there is no expression
 * language here and nothing a user authors that the system then evaluates
 * (ADR-07 becomes trivially satisfied). A rule is a typed trigger, an equality
 * filter over a closed set of keys, and a typed action.
 *
 * The closed sets are the design. A trigger the engine does not know how to
 * fire is a rule that silently never runs, and a filter key nothing populates
 * is a rule that silently never matches — both are worse than a rule that
 * cannot be saved.
 */
export const AUTOMATION_TRIGGERS = [
  'lead.created',
  'lead.assigned',
  'lead.status_changed',
  'lead.sla_breached',
  'lead.nurture_due',
  'deal.stage_changed',
  'deal.idle',
  'subscription.renewal_due',
] as const;
export type AutomationTrigger = (typeof AUTOMATION_TRIGGERS)[number];

export const AUTOMATION_ACTIONS = [
  'assign',
  'apply_playbook',
  'create_task',
  'notify',
  'set_field',
] as const;
export type AutomationAction = (typeof AUTOMATION_ACTIONS)[number];

/**
 * The keys a filter may test.
 *
 * Equality only, and only on values the engine can actually resolve from an
 * event or the record it names.
 */
export const FILTER_KEYS = [
  'source_key',
  'sub_source_key',
  'business_line',
  'territory_id',
  'pipeline_key',
  'stage_key',
  'status',
] as const;
export type FilterKey = (typeof FILTER_KEYS)[number];

const filters = z
  .record(z.string().max(120))
  .refine(
    (value) => Object.keys(value).every((key) => FILTER_KEYS.includes(key as FilterKey)),
    { message: `A filter key must be one of: ${FILTER_KEYS.join(', ')}.` },
  );

/** `assign` — to a named user, a team's round robin, or a role's. */
const assignParams = z.object({
  strategy: z.enum(['user', 'team', 'role']),
  userId: z.string().uuid().optional(),
  teamId: z.string().uuid().optional(),
  roleKey: z.string().max(60).optional(),
});

const applyPlaybookParams = z.object({
  playbookKey: z.string().min(1).max(60),
  /** Defaults to the record's owner, which is almost always what is wanted. */
  assigneeId: z.string().uuid().optional(),
});

const createTaskParams = z.object({
  title: z.string().min(1).max(200),
  description: z.string().max(2000).optional(),
  type: z.string().max(60).optional(),
  priority: z.enum(['low', 'normal', 'high', 'urgent']).optional(),
  dueInDays: z.number().int().min(0).max(365).optional(),
  assigneeId: z.string().uuid().optional(),
});

const notifyParams = z.object({
  target: z.enum(['owner', 'manager', 'user', 'role']),
  userId: z.string().uuid().optional(),
  roleKey: z.string().max(60).optional(),
  template: z.string().max(60),
  urgent: z.boolean().optional(),
});

const setFieldParams = z.object({
  /** Only fields the engine knows how to write; checked in the service. */
  field: z.string().min(1).max(60),
  value: z.union([z.string().max(500), z.number(), z.boolean(), z.null()]),
});

export const createRuleRequestSchema = z
  .object({
    name: z.string().min(1).max(200),
    position: z.number().int().min(0).max(999).optional(),
    enabled: z.boolean().optional(),
    trigger: z.enum(AUTOMATION_TRIGGERS),
    triggerDays: z.number().int().min(1).max(365).nullish(),
    filters: filters.optional(),
    action: z.enum(AUTOMATION_ACTIONS),
    actionParams: z.record(z.unknown()),
  })
  .refine(
    (rule) => rule.trigger !== 'deal.idle' || typeof rule.triggerDays === 'number',
    {
      message: 'deal.idle needs triggerDays — how many days of silence count.',
      path: ['triggerDays'],
    },
  );
export type CreateRuleRequest = z.infer<typeof createRuleRequestSchema>;

export const updateRuleRequestSchema = z.object({
  name: z.string().min(1).max(200).optional(),
  position: z.number().int().min(0).max(999).optional(),
  enabled: z.boolean().optional(),
  filters: filters.optional(),
  actionParams: z.record(z.unknown()).optional(),
  triggerDays: z.number().int().min(1).max(365).nullish(),
});
export type UpdateRuleRequest = z.infer<typeof updateRuleRequestSchema>;

export const dryRunRequestSchema = z.object({
  trigger: z.enum(AUTOMATION_TRIGGERS),
  /** A synthetic event payload — what the engine would have received. */
  payload: z.record(z.unknown()),
});
export type DryRunRequest = z.infer<typeof dryRunRequestSchema>;

/** Validators per action, so a malformed rule is refused at save time. */
export const ACTION_PARAM_SCHEMAS = {
  assign: assignParams,
  apply_playbook: applyPlaybookParams,
  create_task: createTaskParams,
  notify: notifyParams,
  set_field: setFieldParams,
} as const;
