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
import { AccountModule, AccountService, ContactService } from '../../account/index.js';
import { OpportunityService, PipelineModule } from '../../pipeline/index.js';
import { AssignmentService } from './service/assignment.service.js';
import { BulkService } from './service/bulk.service.js';
import { ConversionService } from './service/conversion.service.js';
import { DedupeService } from './service/dedupe.service.js';
import { InboundService } from './service/inbound.service.js';
import { LeadListService } from './service/lead-list.service.js';
import { LeadService } from './service/lead.service.js';
import { MergeService } from './service/merge.service.js';
import { ScoringService } from './service/scoring.service.js';
import { SlaService } from './service/sla.service.js';
import { LeadEventHandlers } from './jobs/lead.handlers.js';
import { LeadJobs } from './jobs/lead.jobs.js';
import { InboundController } from './http/inbound.controller.js';
import { LeadRulesController } from './http/lead-rules.controller.js';
import { LeadsController } from './http/leads.controller.js';

/**
 * Wiring for `lead` (FR-02).
 *
 * Every dependency names its token explicitly, for the same reason the other
 * modules do: `tsx` compiles with esbuild, which does not implement
 * `emitDecoratorMetadata`, so a type-only constructor parameter resolves to
 * `undefined` in development and the app boots only when built with `tsc`.
 */
@Module({
  // Nest resolves a provider only from a module that exports it AND that this
  // module imports. Conversion depends on account and pipeline, and the list
  // service on admin custom fields, so those imports are the dependency made
  // explicit — the same relationships the barrel imports above declare at the
  // type level.
  imports: [AccountModule, AdminModule, PipelineModule],
  controllers: [LeadsController, InboundController, LeadRulesController],
  providers: [
    {
      provide: DedupeService,
      inject: [TenantDb],
      useFactory: (db: TenantDb): DedupeService => new DedupeService(db),
    },
    {
      provide: AssignmentService,
      inject: [TenantDb, REDIS],
      useFactory: (db: TenantDb, redis: Redis): AssignmentService =>
        new AssignmentService(db, redis),
    },
    {
      provide: SlaService,
      inject: [TenantDb],
      useFactory: (db: TenantDb): SlaService => new SlaService(db),
    },
    {
      provide: ScoringService,
      inject: [TenantDb],
      useFactory: (db: TenantDb): ScoringService => new ScoringService(db),
    },
    {
      provide: LeadService,
      inject: [
        TenantDb,
        DedupeService,
        AssignmentService,
        SlaService,
        ScoringService,
        AuditWriter,
      ],
      useFactory: (
        db: TenantDb,
        dedupe: DedupeService,
        assignment: AssignmentService,
        sla: SlaService,
        scoring: ScoringService,
        audit: AuditWriter,
      ): LeadService =>
        new LeadService(db, dedupe, assignment, sla, scoring, audit),
    },
    {
      provide: MergeService,
      inject: [TenantDb, AuditWriter],
      useFactory: (db: TenantDb, audit: AuditWriter): MergeService =>
        new MergeService(db, audit),
    },
    {
      provide: ConversionService,
      inject: [
        TenantDb,
        AccountService,
        ContactService,
        OpportunityService,
        AuditWriter,
      ],
      useFactory: (
        db: TenantDb,
        accounts: AccountService,
        contacts: ContactService,
        opportunities: OpportunityService,
        audit: AuditWriter,
      ): ConversionService =>
        new ConversionService(db, accounts, contacts, opportunities, audit),
    },
    {
      provide: LeadListService,
      inject: [TenantDb, AccessService, CustomFieldService],
      useFactory: (
        db: TenantDb,
        access: AccessService,
        customFields: CustomFieldService,
      ): LeadListService => new LeadListService(db, access, customFields),
    },
    {
      provide: BulkService,
      inject: [TenantDb, REDIS],
      useFactory: (db: TenantDb, redis: Redis): BulkService =>
        new BulkService(db, redis),
    },
    {
      provide: InboundService,
      inject: [TenantDb, LeadService],
      useFactory: (db: TenantDb, leads: LeadService): InboundService =>
        new InboundService(db, leads),
    },
    {
      provide: LeadEventHandlers,
      inject: [ScoringService, SlaService],
      useFactory: (
        scoring: ScoringService,
        sla: SlaService,
      ): LeadEventHandlers => new LeadEventHandlers(scoring, sla),
    },
    {
      provide: LeadJobs,
      inject: [
        TenantDb,
        REDIS,
        SlaService,
        LeadService,
        BulkService,
        AuditWriter,
        TENANT_DIRECTORY,
      ],
      useFactory: (
        db: TenantDb,
        redis: Redis,
        sla: SlaService,
        leads: LeadService,
        bulk: BulkService,
        audit: AuditWriter,
        tenants: TenantDirectory,
      ): LeadJobs => new LeadJobs(db, redis, sla, leads, bulk, audit, tenants),
    },
  ],
  exports: [
    LeadService,
    MergeService,
    LeadListService,
    LeadEventHandlers,
    LeadJobs,
    ScoringService,
  ],
})
export class LeadModule {}
