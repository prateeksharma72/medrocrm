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
import { ForbiddenError } from '../../../../shared-kernel/errors/problem.js';
import { hasScope, type SecurityPrincipal } from '../../../../shared-kernel/security/principal.js';
import { CurrentUser, RequirePermission } from '../../../identity/index.js';
import {
  createAccountRequestSchema,
  createEngagementRequestSchema,
  shareAccountRequestSchema,
  updateAccountRequestSchema,
} from '../../dto/account.dto.js';
import { AccountService } from '../service/account.service.js';
import { AccountViewService } from '../service/account-view.service.js';
import { SubscriptionService } from '../service/subscription.service.js';

/** NFR-04: every query is parsed. Shared by the list routes of this controller. */
export const listQuerySchema = qs.object({
  filter: qs.text(2000),
  sort: qs.text(100),
  limit: qs.limit(),
  cursor: qs.cursor(),
});
export const accountViewQuerySchema = qs.object({ view: qs.oneOf(['full']) });

/**
 * `/api/v1/accounts` — FR-03.1, FR-03.3, FR-03.4, FR-03.6.
 *
 * The controller validates and maps; the services own the transaction and the
 * rules (TAD 2.3). One authorization check lives here rather than in a guard:
 * deleting is manager-only (FRD 3.3), which is a question about the caller's
 * SCOPE, and a guard only knows they hold the permission at all.
 */
@Controller('accounts')
export class AccountsController {
  constructor(
    @Inject(AccountService) private readonly accounts: AccountService,
    @Inject(AccountViewService) private readonly view: AccountViewService,
    @Inject(SubscriptionService) private readonly subscriptions: SubscriptionService,
  ) {}

  @Get()
  @RequirePermission('account.read')
  async list(
    @CurrentUser() principal: SecurityPrincipal,
    @Query() query: Record<string, unknown>,
  ) {
    const { filter, sort, limit, cursor } = listQuerySchema.parse(query);
    return this.accounts.list(principal, { filter, sort, limit, cursor });
  }

  /**
   * FR-03.1 create.
   *
   * A domain collision comes back as 200 with `conflicts` rather than a 409:
   * FR-03.1 asks for a *merge suggestion*, and the form has to render the
   * candidate accounts. A 4xx would make the SPA's error handler swallow them.
   */
  @Post()
  @RequirePermission('account.write')
  async create(
    @CurrentUser() principal: SecurityPrincipal,
    @Body() body: unknown,
  ) {
    const input = createAccountRequestSchema.parse(body);
    const result = await this.accounts.create(principal, input);

    if (result.conflicts) {
      return {
        created: false,
        conflicts: result.conflicts,
        suggestion: 'merge_or_proceed_without_domain',
      };
    }
    return { created: true, id: result.accountId };
  }

  /** The Account 360 (FR-03.3). */
  @Get(':id')
  @RequirePermission('account.read')
  async get(
    @CurrentUser() principal: SecurityPrincipal,
    @Param('id') id: string,
    @Query() query: Record<string, unknown>,
  ) {
    const { view } = accountViewQuerySchema.parse(query);
    if (view === 'full') return this.view.view(principal, id);
    return this.accounts.get(principal, id);
  }

  /** One 360 tab, for lazy loading (FR-03.3: "each tab loads within 2 s"). */
  @Get(':id/panels/:key')
  @RequirePermission('account.read')
  async panel(
    @CurrentUser() principal: SecurityPrincipal,
    @Param('id') id: string,
    @Param('key') key: string,
  ) {
    return this.view.panel(principal, id, key);
  }

  @Get(':id/children')
  @RequirePermission('account.read')
  async children(
    @CurrentUser() principal: SecurityPrincipal,
    @Param('id') id: string,
  ) {
    return this.accounts.children(principal, id);
  }

  @Patch(':id')
  @RequirePermission('account.write')
  async update(
    @CurrentUser() principal: SecurityPrincipal,
    @Param('id') id: string,
    @Body() body: unknown,
  ) {
    const patch = updateAccountRequestSchema.parse(body);
    // Zod's `.partial()` produces `T | undefined` for every key, which under
    // `exactOptionalPropertyTypes` is not the same as an absent key. Dropping
    // the undefined entries is what makes "field not sent" and "field set to
    // undefined" the same thing again — and a patch must not clear a column
    // the caller never mentioned.
    const defined = Object.fromEntries(
      Object.entries(patch).filter(([, value]) => value !== undefined),
    );
    return this.accounts.update(principal, id, defined);
  }

  /** FR-03.4 team access. */
  @Post(':id/shares')
  @RequirePermission('account.write')
  async share(
    @CurrentUser() principal: SecurityPrincipal,
    @Param('id') id: string,
    @Body() body: unknown,
  ) {
    const input = shareAccountRequestSchema.parse(body);
    return this.accounts.share(principal, id, {
      userId: input.userId ?? null,
      teamId: input.teamId ?? null,
      access: input.access,
    });
  }

  /** FR-03.6 engagement, the services counterpart of a subscription. */
  @Post(':id/engagements')
  @RequirePermission('account.write')
  async createEngagement(
    @CurrentUser() principal: SecurityPrincipal,
    @Param('id') id: string,
    @Body() body: unknown,
  ) {
    const input = createEngagementRequestSchema.parse({ ...(body as object), accountId: id });
    return this.subscriptions.createEngagement(principal, input);
  }

  /**
   * Soft delete. Manager-only: FRD 3.3 gives a Rep no delete at all, and
   * holding `account.write` at `own` scope is exactly what a Rep has.
   */
  @Delete(':id')
  @HttpCode(204)
  @RequirePermission('account.write')
  async remove(
    @CurrentUser() principal: SecurityPrincipal,
    @Param('id') id: string,
  ): Promise<void> {
    if (!hasScope(principal, 'account.write', 'all')) {
      throw new ForbiddenError('Only a manager may delete an account.');
    }
    await this.accounts.softDelete(principal, id);
  }
}
