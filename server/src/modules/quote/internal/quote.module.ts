import { Module } from '@nestjs/common';
import { AuditWriter } from '../../../shared-kernel/audit/audit.writer.js';
import { TenantDb } from '../../../shared-kernel/db/tenant-db.js';
import { AccessService, UserService } from '../../identity/index.js';
import { AdminModule, ConfigurationService } from '../../admin/index.js';
import { AccountModule, AccountService, ContactService } from '../../account/index.js';
import { OpportunityService, PipelineModule } from '../../pipeline/index.js';
import { ActivityModule, AttachmentService } from '../../activity/index.js';
import { PDF_RENDERER, type PdfRenderer } from '../dto/pdf.contract.js';
import { QuotesController } from './http/quotes.controller.js';
import { QuoteEventHandlers } from './jobs/quote.handlers.js';
import { PriceBookService } from './service/price-book.service.js';
import { ProposalService } from './service/proposal.service.js';
import { QuoteService } from './service/quote.service.js';

/**
 * Wiring for `quote` (FR-07).
 *
 * `PDF_RENDERER` comes from the composition root's `AdaptersModule`: Chromium is
 * a deployment fact (ADR-10), and a test binds a fake without touching this file.
 *
 * Dependencies run one way — `quote` reads `account`, `pipeline`, `activity` and
 * `admin`; none of them imports `quote`. `account` gets plan prices through the
 * `PLAN_PRICING` port, bound in `PortsModule`.
 */
@Module({
  imports: [AdminModule, AccountModule, PipelineModule, ActivityModule],
  controllers: [QuotesController],
  providers: [
    {
      provide: PriceBookService,
      inject: [TenantDb, AccessService],
      useFactory: (db: TenantDb, access: AccessService): PriceBookService =>
        new PriceBookService(db, access),
    },
    {
      provide: QuoteService,
      inject: [
        TenantDb,
        AuditWriter,
        AccessService,
        UserService,
        ConfigurationService,
        AccountService,
        ContactService,
        OpportunityService,
        AttachmentService,
        PriceBookService,
        PDF_RENDERER,
      ],
      useFactory: (
        db: TenantDb,
        audit: AuditWriter,
        access: AccessService,
        users: UserService,
        configuration: ConfigurationService,
        accounts: AccountService,
        contacts: ContactService,
        opportunities: OpportunityService,
        attachments: AttachmentService,
        priceBook: PriceBookService,
        renderer: PdfRenderer,
      ): QuoteService =>
        new QuoteService(
          db,
          audit,
          access,
          users,
          configuration,
          accounts,
          contacts,
          opportunities,
          attachments,
          priceBook,
          renderer,
        ),
    },
    {
      provide: ProposalService,
      inject: [TenantDb, QuoteService, AttachmentService, PDF_RENDERER],
      useFactory: (
        db: TenantDb,
        quotes: QuoteService,
        attachments: AttachmentService,
        renderer: PdfRenderer,
      ): ProposalService => new ProposalService(db, quotes, attachments, renderer),
    },
    {
      provide: QuoteEventHandlers,
      inject: [QuoteService],
      useFactory: (quotes: QuoteService): QuoteEventHandlers => new QuoteEventHandlers(quotes),
    },
  ],
  exports: [PriceBookService, QuoteService, ProposalService, QuoteEventHandlers],
})
export class QuoteModule {}
