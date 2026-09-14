import { Module } from '@nestjs/common';
import type { Redis } from 'ioredis';
import { AuditWriter } from '../../../shared-kernel/audit/audit.writer.js';
import { TenantDb } from '../../../shared-kernel/db/tenant-db.js';
import { REDIS } from '../../../shared-kernel/di/tokens.js';
import { AccessService, UserService } from '../../identity/index.js';
import { LeadModule, LeadService, MergeService } from '../../lead/index.js';
import { ReportingModule, ReportService } from '../../reporting/index.js';
import { STORAGE_PROVIDER, type StorageProvider } from '../../activity/index.js';
import { MAIL_SENDER, type MailSender } from '../../notification/index.js';
import { DataController } from './http/data.controller.js';
import { DataJobs } from './jobs/data.jobs.js';
import { DataQueue } from './jobs/data.queue.js';
import { ExportService } from './service/export.service.js';
import { ImportService } from './service/import.service.js';

/**
 * Wiring for `data` (FR-12.2, FR-12.3). Storage and mail are the composition
 * root's global adapters.
 */
@Module({
  imports: [LeadModule, ReportingModule],
  controllers: [DataController],
  providers: [
    {
      provide: DataQueue,
      inject: [REDIS],
      useFactory: (redis: Redis): DataQueue => new DataQueue(redis),
    },
    {
      provide: ImportService,
      inject: [TenantDb, AuditWriter, AccessService, LeadService, MergeService, STORAGE_PROVIDER, DataQueue],
      useFactory: (
        db: TenantDb,
        audit: AuditWriter,
        access: AccessService,
        leads: LeadService,
        merges: MergeService,
        storage: StorageProvider,
        queue: DataQueue,
      ): ImportService => new ImportService(db, audit, access, leads, merges, storage, queue),
    },
    {
      provide: ExportService,
      inject: [TenantDb, AuditWriter, AccessService, UserService, ReportService, STORAGE_PROVIDER, MAIL_SENDER, DataQueue],
      useFactory: (
        db: TenantDb,
        audit: AuditWriter,
        access: AccessService,
        users: UserService,
        reports: ReportService,
        storage: StorageProvider,
        mail: MailSender,
        queue: DataQueue,
      ): ExportService => new ExportService(db, audit, access, users, reports, storage, mail, queue),
    },
    {
      provide: DataJobs,
      inject: [REDIS, ImportService, ExportService],
      useFactory: (redis: Redis, imports: ImportService, exports: ExportService): DataJobs =>
        new DataJobs(redis, imports, exports),
    },
  ],
  exports: [ImportService, ExportService, DataJobs, DataQueue],
})
export class DataModule {}
