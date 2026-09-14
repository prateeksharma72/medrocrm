import { Global, Module } from '@nestjs/common';
import { ModuleRef } from '@nestjs/core';
import {
  ACCOUNT_PANELS,
  PLAN_PRICING,
  type AccountPanelProvider,
  type PlanPricing,
} from '../modules/account/index.js';
import { PriceBookService } from '../modules/quote/index.js';
import {
  ActivityModule,
  ActivityTaskCreator,
  TimelineAccountPanel,
} from '../modules/activity/index.js';
import {
  OpportunityAccountPanel,
  PipelineModule,
  TASK_CREATOR,
  type TaskCreator,
} from '../modules/pipeline/index.js';

/**
 * Where the cross-module ports and the provider adapters get bound (TAD 2.12,
 * ADR-06).
 *
 * Two bindings, and both are the interesting kind: each was declared on Day 3
 * against a module that did not exist yet, and neither declaring module changes
 * at all today to pick up an implementation.
 *
 *   **`ACCOUNT_PANELS`** — the Account 360's tabs (FR-03.3). `pipeline`
 *   contributed the opportunities tab in week one; `activity` adds the timeline
 *   now, as one more entry in the array.
 *
 *   **`TASK_CREATOR`** — FR-04.9's onboarding tasks. Until today this was a
 *   recorder that returned no ids and a MedroWorks win listed the tasks it
 *   wanted without creating any. It now points at `activity`, and the close
 *   path is unchanged.
 *
 * The ADR-06 provider adapters are bound in `AdaptersModule` instead, because
 * `ActivityModule` consumes one of them and this module imports
 * `ActivityModule` — a module cannot both import a module and supply what that
 * module needs to construct itself.
 */
@Global()
@Module({
  imports: [PipelineModule, ActivityModule],
  providers: [
    {
      provide: ACCOUNT_PANELS,
      inject: [OpportunityAccountPanel, TimelineAccountPanel],
      useFactory: (
        opportunities: OpportunityAccountPanel,
        timeline: TimelineAccountPanel,
      ): AccountPanelProvider[] => [opportunities, timeline],
    },
    {
      provide: TASK_CREATOR,
      inject: [ActivityTaskCreator],
      useFactory: (tasks: ActivityTaskCreator): TaskCreator => tasks,
    },
    {
      // FR-07.1: MedroWorks MRR from the price book. Resolved per call through
      // ModuleRef because `quote` imports `account`, which consumes this port —
      // importing QuoteModule here would make account's construction depend on
      // itself. `strict: false` finds the instance QuoteModule already built.
      provide: PLAN_PRICING,
      inject: [ModuleRef],
      useFactory: (ref: ModuleRef): PlanPricing => ({
        priceFor: (input) => ref.get(PriceBookService, { strict: false }).priceFor(input),
      }),
    },
  ],
  exports: [ACCOUNT_PANELS, TASK_CREATOR, PLAN_PRICING],
})
export class PortsModule {}
