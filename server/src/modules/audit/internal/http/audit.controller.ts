import { Controller, Get, Inject, Param, Query } from '@nestjs/common';
import type { SecurityPrincipal } from '../../../../shared-kernel/security/principal.js';
import { CurrentUser, RequirePermission } from '../../../identity/index.js';
import { AuditService } from '../service/audit.service.js';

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
    @Query('actorId') actorId?: string,
    @Query('objectType') objectType?: string,
    @Query('objectId') objectId?: string,
    @Query('action') action?: string,
    @Query('from') from?: string,
    @Query('to') to?: string,
    @Query('cursor') cursor?: string,
    @Query('limit') limit?: string,
  ) {
    return this.audit.search(principal, {
      actorId,
      objectType,
      objectId,
      action,
      from,
      to,
      cursor,
      limit: limit ? Number(limit) : undefined,
    });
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
    @Query('field') field?: string,
    @Query('limit') limit?: string,
  ) {
    return this.audit.fieldHistory(principal, objectType, objectId, {
      field,
      limit: limit ? Number(limit) : undefined,
    });
  }
}
