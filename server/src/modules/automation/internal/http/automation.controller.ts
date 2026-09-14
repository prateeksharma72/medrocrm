import { qs } from '../../../../shared-kernel/http/query-schemas.js';
import {
  Body,
  Controller,
  Get,
  Inject,
  Param,
  Patch,
  Post,
  Query,
} from '@nestjs/common';
import type { SecurityPrincipal } from '../../../../shared-kernel/security/principal.js';
import { CurrentUser, RequirePermission } from '../../../identity/index.js';
import {
  createRuleRequestSchema,
  dryRunRequestSchema,
  updateRuleRequestSchema,
} from '../../dto/automation.dto.js';
import { AutomationService } from '../service/automation.service.js';

/** NFR-04: every body and query is parsed. */
export const enabledBodySchema = qs.object({ enabled: qs.boolean().optional() });
export const executionsQuerySchema = qs.object({
  ruleId: qs.uuid(),
  relatedId: qs.uuid(),
  limit: qs.limit(),
});

/**
 * `/api/v1/admin/automation` — FR-08 (MVP subset), FR-16.1.
 *
 * Under `/admin` because these are configuration, and `pipeline.configure` is
 * the capability FRD 3.3 gives to Super Admin and Manager — the same one that
 * governs pipelines and stages. A rule that reassigns leads is exactly as
 * consequential as a stage definition.
 */
@Controller('admin/automation')
export class AutomationController {
  constructor(
    @Inject(AutomationService) private readonly automation: AutomationService,
  ) {}

  @Get('rules')
  @RequirePermission('pipeline.configure')
  async list(@CurrentUser() principal: SecurityPrincipal) {
    return this.automation.list(principal);
  }

  @Post('rules')
  @RequirePermission('pipeline.configure')
  async create(
    @CurrentUser() principal: SecurityPrincipal,
    @Body() body: unknown,
  ) {
    const input = createRuleRequestSchema.parse(body);
    return this.automation.create(principal, input);
  }

  @Patch('rules/:id')
  @RequirePermission('pipeline.configure')
  async update(
    @CurrentUser() principal: SecurityPrincipal,
    @Param('id') id: string,
    @Body() body: unknown,
  ) {
    const patch = updateRuleRequestSchema.parse(body);
    await this.automation.update(principal, id, patch);
    return { updated: true };
  }

  /** Enable/disable, separately: it is the one edit made in a hurry. */
  @Post('rules/:id/enabled')
  @RequirePermission('pipeline.configure')
  async setEnabled(
    @CurrentUser() principal: SecurityPrincipal,
    @Param('id') id: string,
    @Body() body: unknown,
  ) {
    const enabled = enabledBodySchema.parse(body ?? {}).enabled !== false;
    await this.automation.update(principal, id, { enabled });
    return { enabled };
  }

  /**
   * What would fire, and why the rest would not.
   *
   * The real evaluation path with writes suppressed, so the answer cannot drift
   * from the behaviour the way a second implementation would.
   */
  @Post('dry-run')
  @RequirePermission('pipeline.configure')
  async dryRun(
    @CurrentUser() principal: SecurityPrincipal,
    @Body() body: unknown,
  ) {
    const input = dryRunRequestSchema.parse(body);
    return this.automation.dryRun(principal, input);
  }

  /** FR-08.3: the execution history, with outcomes. */
  @Get('executions')
  @RequirePermission('audit.read')
  async executions(
    @CurrentUser() principal: SecurityPrincipal,
    @Query() query: Record<string, unknown>,
  ) {
    const { ruleId, relatedId, limit } = executionsQuerySchema.parse(query);
    return this.automation.executions(principal, { ruleId, relatedId, limit });
  }
}
