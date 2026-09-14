import { qs } from '../../../../shared-kernel/http/query-schemas.js';
import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Inject,
  Param,
  Patch,
  Post,
  Query,
} from '@nestjs/common';
import type { SecurityPrincipal } from '../../../../shared-kernel/security/principal.js';
import { CurrentUser, RequirePermission } from '../../../identity/index.js';
import {
  createOpportunityRequestSchema,
  lineItemRequestSchema,
  moveStageRequestSchema,
  updateOpportunityRequestSchema,
} from '../../dto/opportunity.dto.js';
import { LineItemService } from '../service/line-item.service.js';
import { OpportunityService } from '../service/opportunity.service.js';
import { StageService } from '../service/stage.service.js';

/** NFR-04: every query is parsed. */
export const listQuerySchema = qs.object({
  filter: qs.text(2000),
  sort: qs.text(100),
  limit: qs.limit(),
  cursor: qs.cursor(),
});
export const staleQuerySchema = qs.object({ pipeline: qs.text(60) });
export const requirementsQuerySchema = qs.object({ stage: qs.requiredText(60) });

/**
 * `/api/v1/opportunities` — FR-04.2 to FR-04.9.
 *
 * The stage move is the route worth noting: a refused move returns **200 with
 * `moved: false` and the list of missing items**, not a 4xx. FR-04.1 requires
 * the rejection to carry what is missing, and a 4xx would send the SPA's error
 * handler down a path that discards the body — which is the only part of the
 * response the user needs.
 */
@Controller('opportunities')
export class OpportunitiesController {
  constructor(
    @Inject(OpportunityService) private readonly opportunities: OpportunityService,
    @Inject(StageService) private readonly stages: StageService,
    @Inject(LineItemService) private readonly lineItems: LineItemService,
  ) {}

  @Get()
  @RequirePermission('deal.read')
  async list(
    @CurrentUser() principal: SecurityPrincipal,
    @Query() query: Record<string, unknown>,
  ) {
    const { filter, sort, limit, cursor } = listQuerySchema.parse(query);
    return this.opportunities.list(principal, { filter, sort, limit, cursor });
  }

  /** FR-04.4's Stale Deals list. Above `:id` so the literal path wins. */
  @Get('stale')
  @RequirePermission('deal.read')
  async stale(
    @CurrentUser() principal: SecurityPrincipal,
    @Query() query: Record<string, unknown>,
  ) {
    return this.opportunities.stale(principal, staleQuerySchema.parse(query).pipeline);
  }

  @Post()
  @RequirePermission('deal.write')
  async create(
    @CurrentUser() principal: SecurityPrincipal,
    @Body() body: unknown,
  ) {
    const input = createOpportunityRequestSchema.parse(body);
    return this.opportunities.create(principal, input);
  }

  @Get(':id')
  @RequirePermission('deal.read')
  async get(
    @CurrentUser() principal: SecurityPrincipal,
    @Param('id') id: string,
  ) {
    return this.opportunities.get(principal, id);
  }

  @Patch(':id')
  @RequirePermission('deal.write')
  async update(
    @CurrentUser() principal: SecurityPrincipal,
    @Param('id') id: string,
    @Body() body: unknown,
  ) {
    const patch = updateOpportunityRequestSchema.parse(body);
    await this.opportunities.update(principal, id, patch);
    return { updated: true };
  }

  /** FR-04.1, FR-04.3, FR-04.5 — the gated stage move. */
  @Post(':id/stage')
  @RequirePermission('deal.write')
  async move(
    @CurrentUser() principal: SecurityPrincipal,
    @Param('id') id: string,
    @Body() body: unknown,
  ) {
    const input = moveStageRequestSchema.parse(body);
    return this.stages.move(principal, id, input);
  }

  /** What a move would require, so the board can say why a card is stuck. */
  @Get(':id/stage-requirements')
  @RequirePermission('deal.read')
  async requirements(
    @CurrentUser() principal: SecurityPrincipal,
    @Param('id') id: string,
    @Query() query: Record<string, unknown>,
  ) {
    return this.stages.requirementsFor(principal, id, requirementsQuerySchema.parse(query).stage);
  }

  @Get(':id/history')
  @RequirePermission('deal.read')
  async history(
    @CurrentUser() principal: SecurityPrincipal,
    @Param('id') id: string,
  ) {
    return this.stages.historyFor(principal, id);
  }

  /** FR-04.9: the summary generated at Closed Won. */
  @Get(':id/handoff')
  @RequirePermission('deal.read')
  async handoff(
    @CurrentUser() principal: SecurityPrincipal,
    @Param('id') id: string,
  ) {
    const deal = await this.opportunities.get(principal, id);
    return { opportunityId: id, handoff: deal.handoffSummary ?? null };
  }

  // --- Line items (FR-04.8) ------------------------------------------------

  @Get(':id/line-items')
  @RequirePermission('deal.read')
  async listLineItems(
    @CurrentUser() principal: SecurityPrincipal,
    @Param('id') id: string,
  ) {
    return this.lineItems.list(principal, id);
  }

  @Post(':id/line-items')
  @RequirePermission('deal.write')
  async addLineItem(
    @CurrentUser() principal: SecurityPrincipal,
    @Param('id') id: string,
    @Body() body: unknown,
  ) {
    const input = lineItemRequestSchema.parse(body);
    return this.lineItems.add(principal, id, input);
  }

  @Delete(':id/line-items/:lineItemId')
  @HttpCode(200)
  @RequirePermission('deal.write')
  async removeLineItem(
    @CurrentUser() principal: SecurityPrincipal,
    @Param('id') id: string,
    @Param('lineItemId') lineItemId: string,
  ) {
    return this.lineItems.remove(principal, id, lineItemId);
  }
}
