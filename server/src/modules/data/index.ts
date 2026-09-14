/**
 * Public surface of the `data` module — FR-12.2 import, FR-12.3 export.
 *
 * Owns: ImportBatch, ImportRow, ImportMapping, ExportJob.
 * Publishes nothing: every imported lead is created through `LeadService`,
 * which publishes LeadCreated itself.
 */
export { DataModule } from './internal/data.module.js';
export { ImportService, IMPORT_CHUNK_SIZE } from './internal/service/import.service.js';
export {
  ExportService,
  REP_EXPORT_CAP,
  EXPORT_LINK_SECONDS,
  EXPORT_OBJECTS,
} from './internal/service/export.service.js';
export { DataJobs } from './internal/jobs/data.jobs.js';
export { DataQueue, IMPORT_QUEUE, EXPORT_QUEUE } from './internal/jobs/data.queue.js';
export { parseTable } from './internal/domain/tabular.js';
export { mapLeadRow, suggestMapping, LEAD_IMPORT_FIELDS } from './internal/domain/lead-import.js';
