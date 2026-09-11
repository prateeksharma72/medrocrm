import { Module } from '@nestjs/common';
import type { Redis } from 'ioredis';
import { AuditWriter } from '../../../shared-kernel/audit/audit.writer.js';
import { TenantDb } from '../../../shared-kernel/db/tenant-db.js';
import { REDIS } from '../../../shared-kernel/di/tokens.js';
import {
  TenantDirectory,
  TENANT_DIRECTORY,
} from '../../../shared-kernel/tenant/tenant-directory.js';
import { AccessService, UserService } from '../../identity/index.js';
import { LeadModule, LeadService } from '../../lead/index.js';
import {
  ActivityModule,
  PlaybookService,
  TaskService,
} from '../../activity/index.js';
import {
  NotificationModule,
  NotificationService,
} from '../../notification/index.js';
import { AutomationController } from './http/automation.controller.js';
import { AutomationEventHandlers } from './jobs/automation.handlers.js';
import { AutomationJobs } from './jobs/automation.jobs.js';
import { AutomationEngine } from './service/automation.engine.js';
import { AutomationService } from './service/automation.service.js';

/**
 * Wiring for `automation` (FR-08, MVP subset).
 *
 * This module imports more than any other, and that is the shape of the thing:
 * an automation engine coordinates other modules' actions. What matters is that
 * every one of those actions goes through the owning module's PUBLIC service —
 * it assigns a lead through `LeadService`, applies a playbook through
 * `PlaybookService`, notifies through `NotificationService` — and that it owns
 * no business tables of its own beyond its rules and its execution log.
 *
 * Nothing imports `automation`, which is what keeps that fan-in from becoming a
 * tangle.
 */
@Module({
  imports: [LeadModule, ActivityModule, NotificationModule],
  controllers: [AutomationController],
  providers: [
    {
      provide: AutomationEngine,
      inject: [
        TenantDb,
        UserService,
        LeadService,
        TaskService,
        PlaybookService,
        NotificationService,
      ],
      useFactory: (
        db: TenantDb,
        users: UserService,
        leads: LeadService,
        tasks: TaskService,
        playbooks: PlaybookService,
        notifications: NotificationService,
      ): AutomationEngine =>
        new AutomationEngine(db, users, leads, tasks, playbooks, notifications),
    },
    {
      provide: AutomationService,
      inject: [TenantDb, AuditWriter, AccessService, AutomationEngine],
      useFactory: (
        db: TenantDb,
        audit: AuditWriter,
        access: AccessService,
        engine: AutomationEngine,
      ): AutomationService => new AutomationService(db, audit, access, engine),
    },
    {
      provide: AutomationEventHandlers,
      inject: [AutomationEngine],
      useFactory: (engine: AutomationEngine): AutomationEventHandlers =>
        new AutomationEventHandlers(engine),
    },
    {
      provide: AutomationJobs,
      inject: [TenantDb, REDIS, AutomationEngine, TENANT_DIRECTORY],
      useFactory: (
        db: TenantDb,
        redis: Redis,
        engine: AutomationEngine,
        tenants: TenantDirectory,
      ): AutomationJobs => new AutomationJobs(db, redis, engine, tenants),
    },
  ],
  exports: [
    AutomationService,
    AutomationEngine,
    AutomationEventHandlers,
    AutomationJobs,
  ],
})
export class AutomationModule {}
