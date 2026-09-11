import { Module } from '@nestjs/common';
import { TenantDb } from '../../../shared-kernel/db/tenant-db.js';
import { AccessService } from '../../identity/index.js';
import { AuditController } from './http/audit.controller.js';
import { AuditService } from './service/audit.service.js';

/**
 * Wiring for `audit` (FR-14.1, FR-14.2).
 *
 * Read-only. The writer is `shared-kernel/audit/audit.writer.ts`, because an
 * audit entry has to commit in the same transaction as the change it records —
 * routing it through this module would make the trail eventually consistent,
 * and an entry that can be lost while the change survives is a log rather than
 * an audit trail.
 *
 * Retention lives in `activity`'s partition job, which already maintains both
 * partitioned tables. Splitting it would mean two schedules for one operation.
 */
@Module({
  controllers: [AuditController],
  providers: [
    {
      provide: AuditService,
      inject: [TenantDb, AccessService],
      useFactory: (db: TenantDb, access: AccessService): AuditService =>
        new AuditService(db, access),
    },
  ],
  exports: [AuditService],
})
export class AuditModule {}
