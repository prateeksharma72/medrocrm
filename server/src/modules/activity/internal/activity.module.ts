import { Module } from '@nestjs/common';
import type { Redis } from 'ioredis';
import type { Pool } from 'pg';
import { AuditWriter } from '../../../shared-kernel/audit/audit.writer.js';
import { TenantDb } from '../../../shared-kernel/db/tenant-db.js';
import { MIGRATE_POOL, REDIS } from '../../../shared-kernel/di/tokens.js';
import {
  TenantDirectory,
  TENANT_DIRECTORY,
} from '../../../shared-kernel/tenant/tenant-directory.js';
import { AccessService, UserService } from '../../identity/index.js';
import { AdminModule, ConfigurationService } from '../../admin/index.js';
import { STORAGE_PROVIDER, type StorageProvider } from '../dto/storage.contract.js';
import { ActivitiesController } from './http/activities.controller.js';
import { TasksController } from './http/tasks.controller.js';
import { ActivityEventHandlers } from './jobs/activity.handlers.js';
import { ActivityJobs } from './jobs/activity.jobs.js';
import { ActivityService } from './service/activity.service.js';
import { AttachmentService } from './service/attachment.service.js';
import { NoteService } from './service/note.service.js';
import { PlaybookService } from './service/playbook.service.js';
import {
  ActivityTaskCreator,
  PartitionGuard,
  TimelineAccountPanel,
} from './service/ports.js';
import { TaskService } from './service/task.service.js';

/**
 * Wiring for `activity` (FR-05).
 *
 * `STORAGE_PROVIDER` is not provided here. Which bucket and which credentials
 * are deployment facts, so the adapter is built in the composition root —
 * exactly as ADR-06 intends, and it is what lets a test bind a fake without
 * touching this file.
 *
 * Every dependency names its token: `tsx` compiles with esbuild, which does not
 * implement `emitDecoratorMetadata`.
 */
@Module({
  imports: [AdminModule],
  controllers: [ActivitiesController, TasksController],
  providers: [
    {
      provide: ActivityService,
      inject: [TenantDb, AccessService],
      useFactory: (db: TenantDb, access: AccessService): ActivityService =>
        new ActivityService(db, access),
    },
    {
      provide: TaskService,
      inject: [TenantDb, AuditWriter, AccessService, ActivityService],
      useFactory: (
        db: TenantDb,
        audit: AuditWriter,
        access: AccessService,
        activities: ActivityService,
      ): TaskService => new TaskService(db, audit, access, activities),
    },
    {
      provide: PlaybookService,
      inject: [
        TenantDb,
        AccessService,
        UserService,
        ConfigurationService,
        TaskService,
      ],
      useFactory: (
        db: TenantDb,
        access: AccessService,
        users: UserService,
        configuration: ConfigurationService,
        tasks: TaskService,
      ): PlaybookService =>
        new PlaybookService(db, access, users, configuration, tasks),
    },
    {
      provide: NoteService,
      inject: [TenantDb, AccessService, ActivityService],
      useFactory: (
        db: TenantDb,
        access: AccessService,
        activities: ActivityService,
      ): NoteService => new NoteService(db, access, activities),
    },
    {
      provide: AttachmentService,
      inject: [TenantDb, AccessService, STORAGE_PROVIDER],
      useFactory: (
        db: TenantDb,
        access: AccessService,
        storage: StorageProvider,
      ): AttachmentService => new AttachmentService(db, access, storage),
    },
    {
      provide: TimelineAccountPanel,
      inject: [ActivityService],
      useFactory: (activities: ActivityService): TimelineAccountPanel =>
        new TimelineAccountPanel(activities),
    },
    {
      provide: ActivityTaskCreator,
      inject: [TenantDb, TaskService],
      useFactory: (db: TenantDb, tasks: TaskService): ActivityTaskCreator =>
        new ActivityTaskCreator(db, tasks),
    },
    {
      provide: PartitionGuard,
      inject: [TenantDb],
      useFactory: (db: TenantDb): PartitionGuard => new PartitionGuard(db),
    },
    {
      provide: ActivityEventHandlers,
      inject: [ActivityService],
      useFactory: (activities: ActivityService): ActivityEventHandlers =>
        new ActivityEventHandlers(activities),
    },
    {
      provide: ActivityJobs,
      inject: [TenantDb, REDIS, TaskService, TENANT_DIRECTORY, MIGRATE_POOL],
      useFactory: (
        db: TenantDb,
        redis: Redis,
        tasks: TaskService,
        tenants: TenantDirectory,
        migratePool: Pool,
      ): ActivityJobs =>
        new ActivityJobs(db, redis, tasks, tenants, migratePool),
    },
  ],
  exports: [
    ActivityService,
    TaskService,
    PlaybookService,
    NoteService,
    AttachmentService,
    TimelineAccountPanel,
    ActivityTaskCreator,
    PartitionGuard,
    ActivityEventHandlers,
    ActivityJobs,
  ],
})
export class ActivityModule {}
