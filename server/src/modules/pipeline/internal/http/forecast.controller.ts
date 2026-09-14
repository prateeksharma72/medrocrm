import { qs } from '../../../../shared-kernel/http/query-schemas.js';
import {
  Body,
  Controller,
  Get,
  Inject,
  Post,
  Query,
} from '@nestjs/common';
import { ForbiddenError } from '../../../../shared-kernel/errors/problem.js';
import { hasScope, type SecurityPrincipal } from '../../../../shared-kernel/security/principal.js';
import { CurrentUser, RequirePermission } from '../../../identity/index.js';
import { createQuotaRequestSchema } from '../../dto/opportunity.dto.js';
import { ForecastService } from '../service/forecast.service.js';

/** NFR-04: every query is parsed. */
export const forecastQuerySchema = qs.object({
  granularity: qs.oneOf(['month', 'quarter']),
  pipelineId: qs.uuid(),
  ownerId: qs.uuid(),
  groupBy: qs.oneOf(['owner']),
  from: qs.date(),
  to: qs.date(),
});
export const attainmentQuerySchema = qs.object({
  periodStart: qs.date(),
  userId: qs.uuid(),
  teamId: qs.uuid(),
});

/**
 * `/api/v1/forecast` and `/api/v1/quotas` — FR-04.6, FR-09.5.
 *
 * Two controllers' worth of routes in one class because they are one question
 * asked twice: what do we expect to close, and against what target. Both read
 * `report.read`, and the ACL narrows the numbers a rep sees to their own deals
 * through the same scope the list views use.
 */
@Controller()
export class ForecastController {
  constructor(@Inject(ForecastService) private readonly forecast: ForecastService) {}

  /** FR-04.6: weighted pipeline, commit vs upside, by period. */
  @Get('forecast')
  @RequirePermission('report.read')
  async weighted(
    @CurrentUser() principal: SecurityPrincipal,
    @Query() query: Record<string, unknown>,
  ) {
    const { granularity, pipelineId, ownerId, groupBy, from, to } = forecastQuerySchema.parse(query);
    return this.forecast.forecast(principal, {
      granularity: granularity === 'quarter' ? 'quarter' : 'month',
      pipelineId,
      ownerId,
      groupByOwner: groupBy === 'owner',
      from,
      to,
    });
  }

  /** FR-09.5: attainment against quota, with the manager roll-up. */
  @Get('quotas')
  @RequirePermission('report.read')
  async quotas(@CurrentUser() principal: SecurityPrincipal) {
    return this.forecast.listQuotas(principal);
  }

  @Get('quotas/attainment')
  @RequirePermission('report.read')
  async attainment(
    @CurrentUser() principal: SecurityPrincipal,
    @Query() query: Record<string, unknown>,
  ) {
    const { periodStart, userId, teamId } = attainmentQuerySchema.parse(query);
    return this.forecast.attainment(principal, { periodStart, userId, teamId });
  }

  /**
   * Setting a quota is a manager act.
   *
   * `report.read` is held by every role, so the capability alone says nothing
   * here — the check is on SCOPE, which is what separates a manager from a rep
   * reading their own numbers.
   */
  @Post('quotas')
  @RequirePermission('report.read')
  async setQuota(
    @CurrentUser() principal: SecurityPrincipal,
    @Body() body: unknown,
  ) {
    if (!hasScope(principal, 'report.read', 'all')) {
      throw new ForbiddenError('Only a manager may set a quota.');
    }
    const input = createQuotaRequestSchema.parse(body);
    return this.forecast.setQuota(principal, input);
  }
}
