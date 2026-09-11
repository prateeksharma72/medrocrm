/**
 * Public surface of the `automation` module — FR-08 (MVP subset).
 *
 * Owns: AutomationRule, AutomationExecution.
 * Publishes: nothing. An automation is a coordinator; what it does is published
 *            by the modules it calls.
 * Consumes:  LeadCreated, LeadAssigned, LeadStatusChanged, SlaBreached,
 *            StageChanged, SubscriptionRenewalDue — plus a swept `deal.idle`,
 *            which is the absence of events and so cannot be one.
 *
 * The visual workflow builder is cut (CLAUDE.md). What ships is a typed
 * trigger, an equality filter over a closed set of keys, and a typed action —
 * which is why ADR-07's "no eval, allow-listed operators" is trivially
 * satisfied here rather than carefully defended: there is nothing to evaluate.
 *
 * Nothing imports this module. It calls other modules' public services and is
 * called by none, which is what keeps its unusually wide fan-in from becoming a
 * tangle.
 */
export { AutomationModule } from './internal/automation.module.js';
export { AutomationService } from './internal/service/automation.service.js';
export { AutomationEngine } from './internal/service/automation.engine.js';
export { AutomationEventHandlers } from './internal/jobs/automation.handlers.js';
export { AutomationJobs } from './internal/jobs/automation.jobs.js';

export type { RuleDetail } from './internal/service/automation.service.js';
export type {
  EvaluationContext,
  RuleOutcome,
  RuleRow,
} from './internal/service/automation.engine.js';

export {
  AUTOMATION_ACTIONS,
  AUTOMATION_TRIGGERS,
  FILTER_KEYS,
  type AutomationAction,
  type AutomationTrigger,
} from './dto/automation.dto.js';
