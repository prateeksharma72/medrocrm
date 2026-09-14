import { Module } from '@nestjs/common';
import type { Redis } from 'ioredis';
import { TenantDb } from '../../../shared-kernel/db/tenant-db.js';
import { REDIS } from '../../../shared-kernel/di/tokens.js';
import {
  TENANT_DIRECTORY,
  type TenantDirectory,
} from '../../../shared-kernel/tenant/tenant-directory.js';
import { AccessService } from '../../identity/index.js';
import { ReportingController } from './http/reporting.controller.js';
import { ReportingJobs } from './jobs/reporting.jobs.js';
import { DashboardService } from './service/dashboard.service.js';
import { ReadModelRefresher } from './service/read-model.refresher.js';
import { ReportService } from './service/report.service.js';

/** Wiring for `reporting` (FR-09.1, FR-09.2). Imports no feature module. */
@Module({
  controllers: [ReportingController],
  providers: [
    {
      provide: ReadModelRefresher,
      inject: [TenantDb, TENANT_DIRECTORY],
      useFactory: (db: TenantDb, tenants: TenantDirectory): ReadModelRefresher =>
        new ReadModelRefresher(db, tenants),
    },
    {
      provide: DashboardService,
      inject: [TenantDb, AccessService],
      useFactory: (db: TenantDb, access: AccessService): DashboardService =>
        new DashboardService(db, access),
    },
    {
      provide: ReportService,
      inject: [TenantDb, AccessService],
      useFactory: (db: TenantDb, access: AccessService): ReportService =>
        new ReportService(db, access),
    },
    {
      provide: ReportingJobs,
      inject: [REDIS, ReadModelRefresher],
      useFactory: (redis: Redis, refresher: ReadModelRefresher): ReportingJobs =>
        new ReportingJobs(redis, refresher),
    },
  ],
  exports: [ReadModelRefresher, DashboardService, ReportService, ReportingJobs],
})
export class ReportingModule {}
