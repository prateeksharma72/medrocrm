import { Module } from '@nestjs/common';
import { AuditWriter } from '../../../shared-kernel/audit/audit.writer.js';
import { TenantDb } from '../../../shared-kernel/db/tenant-db.js';
import { PipelinesController } from './http/pipelines.controller.js';
import { PipelineConfigService } from './service/pipeline-config.service.js';
import { OpportunityService } from './service/opportunity.service.js';

/**
 * Wiring for `pipeline` (FR-04.1 configuration only).
 *
 * Opportunities arrive with FR-04.2. Today this module owns the pipeline and
 * stage definitions — which TAD 3.3 assigns here, not to `admin`, even though
 * the admin console is what edits them.
 */
@Module({
  controllers: [PipelinesController],
  providers: [
    { provide: AuditWriter, useClass: AuditWriter },
    {
      provide: PipelineConfigService,
      inject: [TenantDb, AuditWriter],
      useFactory: (db: TenantDb, audit: AuditWriter): PipelineConfigService =>
        new PipelineConfigService(db, audit),
    },
    {
      provide: OpportunityService,
      inject: [TenantDb, AuditWriter],
      useFactory: (db: TenantDb, audit: AuditWriter): OpportunityService =>
        new OpportunityService(db, audit),
    },
  ],
  exports: [PipelineConfigService, OpportunityService],
})
export class PipelineModule {}
