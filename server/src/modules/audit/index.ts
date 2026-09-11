/**
 * Public surface of the `audit` module — FR-14.1, FR-14.2.
 *
 * Owns: reading `audit_event`. It does not own writing it — that is
 *       `shared-kernel/audit/audit.writer.ts`, because an audit entry must
 *       commit in the same transaction as the change it records.
 * Publishes: nothing.
 * Consumes:  nothing.
 *
 * Field history (FR-14.2) is derived from the `before`/`after` pairs already on
 * every entry rather than stored separately. A parallel `field_history` table
 * would be a second copy of the same facts that could disagree with the first —
 * and the audit log is the copy with no UPDATE grant.
 */
export { AuditModule } from './internal/audit.module.js';
export { AuditService } from './internal/service/audit.service.js';
export type {
  AuditEntryRow,
  FieldChange,
} from './internal/service/audit.service.js';
