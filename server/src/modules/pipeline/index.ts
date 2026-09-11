/**
 * Public surface of the `pipeline` module — FR-04, FR-09.4/9.5.
 *
 * Owns: Pipeline, Stage (today); Opportunity, LineItem, ForecastSnapshot,
 *       Quota, Tender (as FR-04.2 onwards are built).
 * Publishes: OpportunityCreated, StageChanged, OpportunityClosed.
 * Consumes:  LeadConverted, QuoteSent, SignatureCompleted,
 *            SubscriptionRenewalDue.
 *
 * `PipelineConfigService` is exported so the admin console can edit stages and
 * so the quote module can read a stage's probability — reads and configuration
 * writes both go through here rather than through the tables.
 */
export { PipelineModule } from './internal/pipeline.module.js';
export { PipelineConfigService } from './internal/service/pipeline-config.service.js';
export type {
  PipelineWithStages,
  StageInput,
} from './internal/service/pipeline-config.service.js';
