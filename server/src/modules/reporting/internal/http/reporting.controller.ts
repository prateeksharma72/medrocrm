import { Controller, Get, Inject, Param, Query } from '@nestjs/common';
import type { SecurityPrincipal } from '../../../../shared-kernel/security/principal.js';
import { CurrentUser, RequirePermission } from '../../../identity/index.js';
import { dashboardRoleSchema, reportFiltersSchema } from '../../dto/reporting.dto.js';
import { DashboardService } from '../service/dashboard.service.js';
import { ReportService } from '../service/report.service.js';

/**
 * `/api/v1/dashboards/:role` (FR-09.1) and `/api/v1/reports` (FR-09.2).
 *
 * CSV is not served here. FR-09.2's export goes through `POST /exports` so it
 * gets FR-12.3's row cap, watermark and audit entry, rather than a second
 * download path that skips all three.
 */
@Controller()
export class ReportingController {
  constructor(
    @Inject(DashboardService) private readonly dashboards: DashboardService,
    @Inject(ReportService) private readonly reports: ReportService,
  ) {}

  @Get('dashboards/:role')
  @RequirePermission('report.read')
  async dashboard(
    @CurrentUser() principal: SecurityPrincipal,
    @Param('role') role: string,
    @Query() query: Record<string, unknown>,
  ) {
    return this.dashboards.dashboard(
      principal,
      dashboardRoleSchema.parse(role),
      reportFiltersSchema.parse(query),
    );
  }

  @Get('reports')
  @RequirePermission('report.read')
  catalogue(@CurrentUser() principal: SecurityPrincipal) {
    return this.reports.catalogue(principal);
  }

  @Get('reports/:key')
  @RequirePermission('report.read')
  async run(
    @CurrentUser() principal: SecurityPrincipal,
    @Param('key') key: string,
    @Query() query: Record<string, unknown>,
  ) {
    return this.reports.run(principal, key, reportFiltersSchema.parse(query));
  }
}
