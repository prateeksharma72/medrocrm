import { Module } from '@nestjs/common';
import type { Redis } from 'ioredis';
import { AuditWriter } from '../../../shared-kernel/audit/audit.writer.js';
import { TenantDb } from '../../../shared-kernel/db/tenant-db.js';
import { REDIS } from '../../../shared-kernel/di/tokens.js';
import {
  TenantDirectory,
  TENANT_DIRECTORY,
} from '../../../shared-kernel/tenant/tenant-directory.js';
import { AccessService } from '../../identity/index.js';
import { AdminModule, CustomFieldService } from '../../admin/index.js';
import { AccountsController } from './http/accounts.controller.js';
import { ContactsController } from './http/contacts.controller.js';
import { SubscriptionsController } from './http/subscriptions.controller.js';
import { AccountEventHandlers } from './jobs/account.handlers.js';
import { AccountJobs } from './jobs/account.jobs.js';
import { AccountService } from './service/account.service.js';
import { AccountViewService } from './service/account-view.service.js';
import { ContactService } from './service/contact.service.js';
import { SubscriptionService } from './service/subscription.service.js';
import { ACCOUNT_PANELS } from '../dto/account-panels.contract.js';
import { PLAN_PRICING, type PlanPricing } from '../dto/plan-pricing.contract.js';

/**
 * Wiring for `account` (FR-03).
 *
 * Every dependency names its token explicitly: `tsx` compiles with esbuild,
 * which does not implement `emitDecoratorMetadata`, so a type-only constructor
 * parameter resolves to `undefined` in development.
 *
 * `ACCOUNT_PANELS` is not provided here. The 360 view's opportunity, timeline
 * and quote tabs come from other modules, and binding them in the composition
 * root is what keeps the dependency pointing one way — `pipeline` knows about
 * `account`, not the reverse. `AccountViewService` injects the token
 * `@Optional()`, so a build without any provider still serves the view.
 */
@Module({
  imports: [AdminModule],
  controllers: [AccountsController, ContactsController, SubscriptionsController],
  providers: [
    {
      provide: AccountService,
      inject: [TenantDb, AuditWriter, AccessService, CustomFieldService],
      useFactory: (
        db: TenantDb,
        audit: AuditWriter,
        access: AccessService,
        customFields: CustomFieldService,
      ): AccountService => new AccountService(db, audit, access, customFields),
    },
    {
      provide: ContactService,
      inject: [
        TenantDb,
        AuditWriter,
        AccessService,
        CustomFieldService,
        AccountService,
      ],
      useFactory: (
        db: TenantDb,
        audit: AuditWriter,
        access: AccessService,
        customFields: CustomFieldService,
        accounts: AccountService,
      ): ContactService =>
        new ContactService(db, audit, access, customFields, accounts),
    },
    {
      provide: SubscriptionService,
      // `PLAN_PRICING` is bound in the composition root to `quote`'s price
      // book. Optional so a harness building `account` alone still works.
      inject: [TenantDb, AuditWriter, AccessService, { token: PLAN_PRICING, optional: true }],
      useFactory: (
        db: TenantDb,
        audit: AuditWriter,
        access: AccessService,
        planPricing?: PlanPricing,
      ): SubscriptionService =>
        new SubscriptionService(db, audit, access, planPricing),
    },
    {
      provide: AccountViewService,
      inject: [
        AccountService,
        ContactService,
        SubscriptionService,
        AccessService,
        { token: ACCOUNT_PANELS, optional: true },
      ],
      useFactory: (
        accounts: AccountService,
        contacts: ContactService,
        subscriptions: SubscriptionService,
        access: AccessService,
        panels?: never[],
      ): AccountViewService =>
        new AccountViewService(accounts, contacts, subscriptions, access, panels),
    },
    { provide: AccountEventHandlers, useFactory: () => new AccountEventHandlers() },
    {
      provide: AccountJobs,
      inject: [TenantDb, REDIS, SubscriptionService, TENANT_DIRECTORY],
      useFactory: (
        db: TenantDb,
        redis: Redis,
        subscriptions: SubscriptionService,
        tenants: TenantDirectory,
      ): AccountJobs => new AccountJobs(db, redis, subscriptions, tenants),
    },
  ],
  exports: [
    AccountService,
    ContactService,
    SubscriptionService,
    AccountViewService,
    AccountEventHandlers,
    AccountJobs,
  ],
})
export class AccountModule {}
