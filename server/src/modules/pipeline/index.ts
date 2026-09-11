/**
 * Public surface of the `pipeline` module — FR-04, FR-09.5.
 *
 * Owns: Pipeline, Stage, Opportunity, OpportunityLineItem, OpportunitySplit,
 *       OpportunityStageHistory, Quota, Competitor, Product.
 * Publishes: OpportunityCreated, StageChanged, OpportunityClosed.
 * Consumes:  LeadConverted, SubscriptionRenewalDue, ActivityLogged.
 *
 * What other modules use from here:
 *
 *   `OpportunityService.createInTransaction` — FR-02.13 conversion creates a
 *   deal inside its own transaction, because conversion is atomic across three
 *   modules or it is nothing.
 *
 *   `OpportunityAccountPanel` — the opportunities tab of the Account 360 and
 *   the open-deal roll-up behind the account hierarchy, bound to `account`'s
 *   `ACCOUNT_PANELS` port by the composition root. That inversion is what keeps
 *   `account` and `pipeline` from importing each other.
 *
 *   `PipelineConfigService` — stage names and probabilities, read by the admin
 *   console and by the quote module.
 *
 * `TASK_CREATOR` is the port the FR-04.9 handoff uses to create onboarding
 * tasks. `activity` (FR-05.4) binds it on Day 4; until then the requested set
 * is recorded on the handoff summary and nothing is lost.
 */
export { PipelineModule } from './internal/pipeline.module.js';
export { PipelineConfigService } from './internal/service/pipeline-config.service.js';
export { OpportunityService } from './internal/service/opportunity.service.js';
export { StageService } from './internal/service/stage.service.js';
export { LineItemService } from './internal/service/line-item.service.js';
export { BoardService } from './internal/service/board.service.js';
export { ForecastService } from './internal/service/forecast.service.js';
export { CatalogService } from './internal/service/catalog.service.js';
export { OpportunityAccountPanel } from './internal/service/account-panel.provider.js';
export { PipelineEventHandlers } from './internal/jobs/pipeline.handlers.js';

export type {
  CreateOpportunityInput,
  OpportunityRow,
} from './internal/service/opportunity.service.js';
export type {
  MoveResult,
  MoveStageInput,
} from './internal/service/stage.service.js';
export type {
  Board,
  BoardCard,
  BoardColumn,
} from './internal/service/board.service.js';
export type {
  Attainment,
  ForecastBucket,
} from './internal/service/forecast.service.js';
export type {
  PipelineWithStages,
  StageInput,
} from './internal/service/pipeline-config.service.js';

export {
  MEDROWORKS_ONBOARDING,
  TASK_CREATOR,
  type TaskCreator,
  type TaskRequest,
} from './dto/task-port.contract.js';
export {
  forecastCategoryFor,
  isStale,
  missingForStage,
  type DealState,
  type MissingItem,
  type StageDefinition,
} from './internal/domain/stage-rules.js';
