/**
 * Public surface of the `lead` module — FR-02.
 *
 * Owns: Lead, LeadSource, LeadEmail, LeadPhone, ScoringRule, AssignmentRule,
 *       SlaPolicy, SlaTimer, Tag, SavedView, WebForm, BulkJob.
 * Publishes: LeadCreated, LeadAssigned, LeadScored, LeadStatusChanged,
 *            LeadConverted, SlaBreached (TAD Appendix B).
 * Consumes:  EngagementRecorded, ActivityLogged, ProductEventReceived.
 *
 * What is exported is narrow on purpose. `LeadService` and `LeadListService`
 * cover the cross-module reads other modules will need — an activity timeline
 * resolving a name, reporting counting the funnel. `LeadEventHandlers` and
 * `LeadJobs` are exported for the composition root alone: it wires the consumer
 * group and starts the workers, and nothing else should.
 *
 * Nothing that writes another module's data is exported. Conversion calls
 * `account` and `pipeline` through THEIR barrels, never the reverse.
 */
export { LeadModule } from './internal/lead.module.js';

export { LeadService } from './internal/service/lead.service.js';
export type {
  CreateLeadInput,
  CreateLeadResult,
  DuplicateWarning,
} from './internal/service/lead.service.js';

/** FR-12.2's "merge" dedupe strategy reuses the FR-02.5 merge as it is. */
export { MergeService } from './internal/service/merge.service.js';
export type { MergeInput, MergeResult } from './internal/service/merge.service.js';
export type { DuplicateCandidate } from './internal/service/dedupe.service.js';

export { LeadListService } from './internal/service/lead-list.service.js';
export type {
  LeadListRow,
  SavedViewRow,
} from './internal/service/lead-list.service.js';

export {
  ScoringService,
  HOT_LEAD_THRESHOLD,
} from './internal/service/scoring.service.js';
export type {
  ScoreResult,
  ScoringSnapshot,
} from './internal/service/scoring.service.js';

/** For the composition root: the consumer group handlers and the workers. */
export { LeadEventHandlers } from './internal/jobs/lead.handlers.js';
export { LeadJobs } from './internal/jobs/lead.jobs.js';

export { LEAD_STATUSES } from './dto/lead-status.contract.js';
export type { LeadStatus } from './dto/lead-status.contract.js';
export { allowedTransitionsFrom } from './internal/domain/lead-status.js';

export * from './dto/lead.dto.js';
