import { Module } from '@nestjs/common';
import { AuditWriter } from '../../../shared-kernel/audit/audit.writer.js';
import { TenantDb } from '../../../shared-kernel/db/tenant-db.js';
import { AccountService } from './service/account.service.js';

/**
 * Wiring for `account` (FR-03), minimal.
 *
 * `AccountService` is exported because FR-02.13 conversion has to create an
 * account and a contact, and `lead` may not write these tables (ADR-03).
 */
@Module({
  providers: [
    {
      provide: AccountService,
      inject: [TenantDb, AuditWriter],
      useFactory: (db: TenantDb, audit: AuditWriter): AccountService =>
        new AccountService(db, audit),
    },
  ],
  exports: [AccountService],
})
export class AccountModule {}
