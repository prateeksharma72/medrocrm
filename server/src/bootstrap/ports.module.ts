import { Global, Module } from '@nestjs/common';
import {
  ACCOUNT_PANELS,
  type AccountPanelProvider,
} from '../modules/account/index.js';
import {
  OpportunityAccountPanel,
  PipelineModule,
  TASK_CREATOR,
  type TaskCreator,
  type TaskRequest,
} from '../modules/pipeline/index.js';

/**
 * Where the cross-module ports get bound (TAD 2.12).
 *
 * Two modules declare a port they cannot implement themselves, and this is the
 * only place that knows who fills it:
 *
 *   **`ACCOUNT_PANELS`** — the Account 360's tabs (FR-03.3). `account` may not
 *   read `opportunity`, so `pipeline` implements the provider and it is
 *   registered here. Day 4's `activity` module adds a `timeline` provider to
 *   the same array and the 360 gains a tab with no change to `account`.
 *
 *   **`TASK_CREATOR`** — the FR-04.9 onboarding tasks a Closed Won MedroWorks
 *   deal creates. Tasks belong to `activity` (FR-05.4), which does not exist
 *   yet, so the binding below records the request instead of creating one.
 *
 * `@Global()` because these are wiring, not behaviour: the alternative is every
 * feature module importing this one, which would invert the dependency it
 * exists to keep straight.
 */

/**
 * The stand-in `TaskCreator` until `activity` lands (FR-05.4).
 *
 * It returns no ids, which is honest — nothing was created — and the handoff
 * summary records the requested set either way, so the work is visible to
 * whoever opens the deal in the meantime. Deliberately not a silent success:
 * a fake id would be a dangling reference the moment real tasks exist.
 */
class UnimplementedTaskCreator implements TaskCreator {
  async createTasks(tasks: readonly TaskRequest[]): Promise<readonly string[]> {
    return tasks.map(() => '');
  }
}

@Global()
@Module({
  imports: [PipelineModule],
  providers: [
    {
      provide: ACCOUNT_PANELS,
      inject: [OpportunityAccountPanel],
      useFactory: (
        opportunities: OpportunityAccountPanel,
      ): AccountPanelProvider[] => [opportunities],
    },
    { provide: TASK_CREATOR, useClass: UnimplementedTaskCreator },
  ],
  exports: [ACCOUNT_PANELS, TASK_CREATOR],
})
export class PortsModule {}
