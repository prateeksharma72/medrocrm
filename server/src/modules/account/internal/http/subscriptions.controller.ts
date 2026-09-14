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
  createSubscriptionRequestSchema,
  updateSubscriptionRequestSchema,
} from '../../dto/account.dto.js';
import { SubscriptionService } from '../service/subscription.service.js';

/** NFR-04: the MRR calculator's inputs, bounded. */
export const quoteQuerySchema = qs.object({
  employees: qs.positiveInt(),
  foundingPartner: qs.flag(),
});

/** `/api/v1/subscriptions` — FR-03.5, the MedroWorks panel. */
@Controller('subscriptions')
export class SubscriptionsController {
  constructor(
    @Inject(SubscriptionService) private readonly subscriptions: SubscriptionService,
  ) {}

  /**
   * What a headcount would cost, without writing anything.
   *
   * Sales asks this constantly and it is the only honest way to show the
   * volume break and the floor in a form. Declared before `:id` so the literal
   * path wins the route match.
   */
  @Get('quote')
  @RequirePermission('account.read')
  quote(@Query() query: Record<string, unknown>) {
    const { employees, foundingPartner } = quoteQuerySchema.parse(query);
    return this.subscriptions.quote(employees, foundingPartner ?? false);
  }

  @Post()
  @RequirePermission('account.write')
  async create(
    @CurrentUser() principal: SecurityPrincipal,
    @Body() body: unknown,
  ) {
    const input = createSubscriptionRequestSchema.parse(body);
    return this.subscriptions.create(principal, input);
  }

  @Get(':id')
  @RequirePermission('account.read')
  async get(@Param('id') id: string) {
    return this.subscriptions.byId(id);
  }

  @Patch(':id')
  @RequirePermission('account.write')
  async update(
    @CurrentUser() principal: SecurityPrincipal,
    @Param('id') id: string,
    @Body() body: unknown,
  ) {
    const patch = updateSubscriptionRequestSchema.parse(body);
    return this.subscriptions.update(principal, id, {
      ...patch,
      ownerId: patch.ownerId ?? null,
    });
  }
}
