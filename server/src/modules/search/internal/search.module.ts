import { Module } from '@nestjs/common';
import { TenantDb } from '../../../shared-kernel/db/tenant-db.js';
import { AccessService } from '../../identity/index.js';
import { SearchController } from './http/search.controller.js';
import { SearchService } from './service/search.service.js';

/** Wiring for `search` (FR-12.1). */
@Module({
  controllers: [SearchController],
  providers: [
    {
      provide: SearchService,
      inject: [TenantDb, AccessService],
      useFactory: (db: TenantDb, access: AccessService): SearchService =>
        new SearchService(db, access),
    },
  ],
  exports: [SearchService],
})
export class SearchModule {}
