import {
  Inject,
  Module,
  type OnApplicationShutdown,
} from '@nestjs/common';
import { TenantDb } from '../shared-kernel/db/tenant-db.js';
import { RELAY_DB } from '../shared-kernel/di/tokens.js';
import { AccountModule } from '../modules/account/index.js';
import { ActivityModule } from '../modules/activity/index.js';
import { AdminModule } from '../modules/admin/index.js';
import { AuditModule } from '../modules/audit/index.js';
import { AutomationModule } from '../modules/automation/index.js';
import { LeadModule } from '../modules/lead/index.js';
import { IdentityModule } from '../modules/identity/index.js';
import { NotificationModule } from '../modules/notification/index.js';
import { PipelineModule } from '../modules/pipeline/index.js';
import { QuoteModule } from '../modules/quote/index.js';
import { ReportingModule } from '../modules/reporting/index.js';
import { SearchModule } from '../modules/search/index.js';
import { DataModule } from '../modules/data/index.js';
import { readConfig } from './config.js';
import { HealthController } from './health.controller.js';
import { AdaptersModule } from './adapters.module.js';
import { KernelModule } from './kernel.module.js';
import { PortsModule } from './ports.module.js';

/**
 * The composition root (TAD 2.12, ADR-01).
 *
 * This is the only place allowed to import every module's public barrel, and
 * the only place that knows the shape of the whole system. Feature modules
 * never reach across to wire themselves — that is what makes the boundary in
 * `eslint.config.js` enforceable rather than aspirational.
 *
 * Both roles load this module. `MEDRO_ROLE` decides what runs on top of it: the
 * HTTP listener (`web.ts`) or the queue consumers and relay (`worker.ts`).
 *
 * Module order matters in exactly one way: `IdentityModule` registers the
 * global authentication and permission guards, so every route in every module
 * is closed by default and opts out explicitly with `@Public()`.
 */

/**
 * Read once, at module-definition time.
 *
 * `IdentityModule.register` needs the JWT key and the default tenant before
 * Nest's DI graph exists — a module's static shape is decided before any
 * factory runs. Reading env here is also what makes a missing `JWT_SECRET` a
 * startup failure rather than a 500 on the first login.
 */
const bootConfig = readConfig();

@Module({
  imports: [
    KernelModule,
    IdentityModule.register({
      jwtSecret: bootConfig.jwtSecret,
      defaultTenantId: bootConfig.defaultTenantId,
    }),
    AdminModule,
    // The ADR-06 adapters come before the modules that consume them: activity
    // needs object storage to construct its attachment service.
    AdaptersModule,
    // Account before pipeline before lead. An opportunity belongs to an
    // account and conversion calls both, so each module's providers exist
    // before the module that depends on them is constructed.
    AccountModule,
    PipelineModule,
    LeadModule,
    NotificationModule,
    ActivityModule,
    // Automation last among the feature modules: it calls four of them and is
    // called by none.
    AutomationModule,
    AuditModule,
    QuoteModule,
    ReportingModule,
    SearchModule,
    DataModule,
    // Finally the ports, which bind what the modules above declared (the
    // Account 360 panels, the FR-04.9 task creator).
    PortsModule,
  ],
  controllers: [HealthController],
})
export class AppModule implements OnApplicationShutdown {
  // Both tokens named explicitly: esbuild (which `tsx` uses in development)
  // does not emit `design:paramtypes`, so a type-only dependency resolves to
  // undefined there and the app boots only when built with tsc.
  constructor(
    @Inject(TenantDb) private readonly db: TenantDb,
    @Inject(RELAY_DB) private readonly relayDb: TenantDb,
  ) {}

  async onApplicationShutdown(): Promise<void> {
    await Promise.all([this.db.close(), this.relayDb.close()]);
  }
}
