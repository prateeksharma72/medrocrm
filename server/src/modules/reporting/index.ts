/**
 * Public surface of the `reporting` module — FR-09.1, FR-09.2.
 *
 * Owns: the report_* read models and report_refresh.
 * Publishes: nothing. Consumes: nothing — it rebuilds from source tables hourly.
 *
 * The one module whose SQL reads other modules' tables. It does so read-only,
 * inside a tenant scope under RLS, and writes only its own read models.
 * `ReportService` is exported for `data` (FR-12.3), which exports report rows.
 */
export { ReportingModule } from './internal/reporting.module.js';
export { ReportService, type ReportResult } from './internal/service/report.service.js';
export { DashboardService } from './internal/service/dashboard.service.js';
export {
  ReadModelRefresher,
  READ_MODELS,
  type RefreshResult,
} from './internal/service/read-model.refresher.js';
export { ReportingJobs, REPORTING_QUEUE } from './internal/jobs/reporting.jobs.js';
export { toCsv, type ReportFilters } from './internal/service/report-sql.js';
export { reportFiltersSchema } from './dto/reporting.dto.js';
