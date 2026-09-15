import { Module } from '@nestjs/common';
import { AuditWriter } from '../../../shared-kernel/audit/audit.writer.js';
import { TenantDb } from '../../../shared-kernel/db/tenant-db.js';
import { AdminController } from './http/admin.controller.js';
import { FieldsController } from './http/fields.controller.js';
import { PicklistsController } from './http/picklists.controller.js';
import { ConfigurationService } from './service/configuration.service.js';
import { CustomFieldService } from './service/custom-field.service.js';

/**
 * Wiring for `admin` (FR-12.4, FR-16.1).
 *
 * `CustomFieldService` is exported because every module that writes a record
 * with `custom_fields` must validate through it — that is the only way FR-12.4
 * holds without each module reimplementing the engine.
 */
@Module({
  controllers: [AdminController, FieldsController, PicklistsController],
  providers: [
    { provide: AuditWriter, useClass: AuditWriter },
    {
      provide: CustomFieldService,
      inject: [TenantDb, AuditWriter],
      useFactory: (db: TenantDb, audit: AuditWriter): CustomFieldService =>
        new CustomFieldService(db, audit),
    },
    {
      provide: ConfigurationService,
      inject: [TenantDb, AuditWriter],
      useFactory: (db: TenantDb, audit: AuditWriter): ConfigurationService =>
        new ConfigurationService(db, audit),
    },
  ],
  exports: [CustomFieldService, ConfigurationService],
})
export class AdminModule {}
