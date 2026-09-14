import { qs } from '../../../../shared-kernel/http/query-schemas.js';
import { Controller, Get, Inject, Param, Query } from '@nestjs/common';
import type { SecurityPrincipal } from '../../../../shared-kernel/security/principal.js';
import { CurrentUser, RequirePermission } from '../../../identity/index.js';
import { AuditService } from '../service/audit.service.js';

/** NFR-04: every query is parsed. */
export const auditSearchQuerySchema = qs.object({
  actorId: qs.uuid(),
  objectType: qs.text(60),
  objectId: qs.uuid(),
  action: qs.text(40),
  from: qs.instant(),
  to: qs.instant(),
  cursor: qs.cursor(),
  limit: qs.limit(),
});
export const fieldHistoryQuerySchema = qs.object({ field: qs.text(100), limit: qs.limit() });

/**
 * `/api/v1/admin/audit` — FR-14.1, FR-14.2.
 *
 * `audit.read` is held by Super Admin, Manager and Read-only (FRD 3.3), which
 * is wider than most admin routes on purpose: an audit trail nobody can read is
 * a compliance artefact rather than an oversight tool.
 */
@Controller('admin/audit')
export class AuditController {
  constructor(@Inject(AuditService) private readonly audit: AuditService) {}

  /** FR-14.1: searchable by actor, object, action and date range. */
  @Get()
  @RequirePermission('audit.read')
  async search(
    @CurrentUser() principal: SecurityPrincipal,
    @Query() query: Record<string, unknown>,
  ) {
    return this.audit.search(principal, auditSearchQuerySchema.parse(query));
  }

  /**
   * FR-14.2: what changed on one record, field by field.
   *
   * Derived from the audit entries rather than a second table — the log is the
   * copy with no UPDATE grant, and a parallel history could disagree with it.
   */
  @Get('field-history/:objectType/:objectId')
  @RequirePermission('audit.read')
  async fieldHistory(
    @CurrentUser() principal: SecurityPrincipal,
    @Param('objectType') objectType: string,
    @Param('objectId') objectId: string,
    @Query() query: Record<string, unknown>,
  ) {
    const { field, limit } = fieldHistoryQuerySchema.parse(query);
    return this.audit.fieldHistory(principal, objectType, objectId, { field, limit });
  }
}
