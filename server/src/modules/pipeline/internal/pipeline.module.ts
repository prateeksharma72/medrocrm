import { Module } from '@nestjs/common';
import { AuditWriter } from '../../../shared-kernel/audit/audit.writer.js';
import { TenantDb } from '../../../shared-kernel/db/tenant-db.js';
import { AccessService } from '../../identity/index.js';
import { AdminModule, CustomFieldService } from '../../admin/index.js';
import { AccountModule, ContactService } from '../../account/index.js';
import { TASK_CREATOR, type TaskCreator } from '../dto/task-port.contract.js';
import { CatalogController } from './http/catalog.controller.js';
import { ForecastController } from './http/forecast.controller.js';
import { OpportunitiesController } from './http/opportunities.controller.js';
import { PipelinesController } from './http/pipelines.controller.js';
import { PipelineEventHandlers } from './jobs/pipeline.handlers.js';
import { OpportunityAccountPanel } from './service/account-panel.provider.js';
import { BoardService } from './service/board.service.js';
import { CatalogService } from './service/catalog.service.js';
import { ForecastService } from './service/forecast.service.js';
import { LineItemService } from './service/line-item.service.js';
import { OpportunityService } from './service/opportunity.service.js';
import { PipelineConfigService } from './service/pipeline-config.service.js';
import { StageService } from './service/stage.service.js';

/**
 * Wiring for `pipeline` (FR-04, FR-09.5).
 *
 * `AccountModule` is imported because an opportunity belongs to an account and
 * the FR-04.9 handoff summary lists the contacts on the deal — both reads
 * through `account`'s public services. The dependency runs one way: `account`
 * never imports this module, and gets its opportunities tab through the
 * `AccountPanelProvider` port instead.
 *
 * Every dependency names its token: `tsx` compiles with esbuild, which does not
 * implement `emitDecoratorMetadata`.
 */
@Module({
  imports: [AdminModule, AccountModule],
  controllers: [
    PipelinesController,
    OpportunitiesController,
    ForecastController,
    CatalogController,
  ],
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
      inject: [TenantDb, AuditWriter, AccessService, CustomFieldService],
      useFactory: (
        db: TenantDb,
        audit: AuditWriter,
        access: AccessService,
        customFields: CustomFieldService,
      ): OpportunityService =>
        new OpportunityService(db, audit, access, customFields),
    },
    {
      provide: StageService,
      inject: [
        TenantDb,
        AuditWriter,
        AccessService,
        ContactService,
        { token: TASK_CREATOR, optional: true },
      ],
      useFactory: (
        db: TenantDb,
        audit: AuditWriter,
        access: AccessService,
        contacts: ContactService,
        tasks?: TaskCreator,
      ): StageService => new StageService(db, audit, access, contacts, tasks),
    },
    {
      provide: LineItemService,
      inject: [TenantDb, AuditWriter, AccessService, OpportunityService],
      useFactory: (
        db: TenantDb,
        audit: AuditWriter,
        access: AccessService,
        opportunities: OpportunityService,
      ): LineItemService =>
        new LineItemService(db, audit, access, opportunities),
    },
    {
      provide: BoardService,
      inject: [TenantDb, AccessService],
      useFactory: (db: TenantDb, access: AccessService): BoardService =>
        new BoardService(db, access),
    },
    {
      provide: ForecastService,
      inject: [TenantDb, AuditWriter, AccessService],
      useFactory: (
        db: TenantDb,
        audit: AuditWriter,
        access: AccessService,
      ): ForecastService => new ForecastService(db, audit, access),
    },
    {
      provide: CatalogService,
      inject: [TenantDb, AuditWriter, AccessService],
      useFactory: (
        db: TenantDb,
        audit: AuditWriter,
        access: AccessService,
      ): CatalogService => new CatalogService(db, audit, access),
    },
    {
      provide: OpportunityAccountPanel,
      inject: [OpportunityService],
      useFactory: (opportunities: OpportunityService): OpportunityAccountPanel =>
        new OpportunityAccountPanel(opportunities),
    },
    {
      provide: PipelineEventHandlers,
      inject: [OpportunityService],
      useFactory: (opportunities: OpportunityService): PipelineEventHandlers =>
        new PipelineEventHandlers(opportunities),
    },
  ],
  exports: [
    PipelineConfigService,
    OpportunityService,
    StageService,
    LineItemService,
    BoardService,
    ForecastService,
    CatalogService,
    OpportunityAccountPanel,
    PipelineEventHandlers,
  ],
})
export class PipelineModule {}
