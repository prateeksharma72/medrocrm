import { qs } from '../../../../shared-kernel/http/query-schemas.js';
import {
  Body,
  Controller,
  Get,
  Header,
  Inject,
  Param,
  Patch,
  Post,
  Query,
  StreamableFile,
} from '@nestjs/common';
import type { SecurityPrincipal } from '../../../../shared-kernel/security/principal.js';
import { CurrentUser, RequirePermission } from '../../../identity/index.js';
import {
  createQuoteRequestSchema,
  decideApprovalRequestSchema,
  renderProposalRequestSchema,
  updateQuoteRequestSchema,
} from '../../dto/quote.dto.js';
import { PriceBookService } from '../service/price-book.service.js';
import { ProposalService } from '../service/proposal.service.js';
import { QuoteService } from '../service/quote.service.js';

/** NFR-04: every query is parsed. */
export const priceBookQuerySchema = qs.object({ family: qs.oneOf(['services', 'medroworks']) });
export const forOpportunityQuerySchema = qs.object({ opportunityId: qs.requiredUuid() });

/** The quotes list: every quote the caller may see, or one deal's when asked. */
export const quoteListQuerySchema = qs.object({
  opportunityId: qs.uuid(),
  status: qs.text(40),
  limit: qs.limit(),
  cursor: qs.cursor(),
});

/**
 * `/api/v1/quotes`, `/api/v1/price-book`, `/api/v1/approvals` — FR-07.
 *
 * A send that trips an approval rule returns 200 with `status:
 * 'pending_approval'` and the triggers, not an error: FR-07.4 makes approval a
 * normal outcome of sending, and the SPA has to show the rep why.
 */
@Controller()
export class QuotesController {
  constructor(
    @Inject(QuoteService) private readonly quotes: QuoteService,
    @Inject(PriceBookService) private readonly priceBook: PriceBookService,
    @Inject(ProposalService) private readonly proposals: ProposalService,
  ) {}

  @Get('price-book')
  @RequirePermission('quote.read')
  async listPriceBook(
    @CurrentUser() principal: SecurityPrincipal,
    @Query() query: Record<string, unknown>,
  ) {
    return this.priceBook.list(principal, priceBookQuerySchema.parse(query).family);
  }

  @Post('quotes')
  @RequirePermission('quote.write')
  async create(@CurrentUser() principal: SecurityPrincipal, @Body() body: unknown) {
    return this.quotes.create(principal, createQuoteRequestSchema.parse(body));
  }

  @Get('quotes')
  @RequirePermission('quote.read')
  async forOpportunity(
    @CurrentUser() principal: SecurityPrincipal,
    @Query() query: Record<string, unknown>,
  ) {
    const { opportunityId, status, limit, cursor } = quoteListQuerySchema.parse(query);
    if (opportunityId) return this.quotes.forOpportunity(principal, opportunityId);
    return this.quotes.list(principal, { status, limit, cursor });
  }

  @Get('quotes/:id')
  @RequirePermission('quote.read')
  async get(@CurrentUser() principal: SecurityPrincipal, @Param('id') id: string) {
    return this.quotes.get(principal, id);
  }

  @Patch('quotes/:id')
  @RequirePermission('quote.write')
  async update(
    @CurrentUser() principal: SecurityPrincipal,
    @Param('id') id: string,
    @Body() body: unknown,
  ) {
    return this.quotes.update(principal, id, updateQuoteRequestSchema.parse(body));
  }

  @Post('quotes/:id/send')
  @RequirePermission('quote.write')
  async send(@CurrentUser() principal: SecurityPrincipal, @Param('id') id: string) {
    return this.quotes.send(principal, id);
  }

  @Post('quotes/:id/approval')
  @RequirePermission('quote.approve')
  async decide(
    @CurrentUser() principal: SecurityPrincipal,
    @Param('id') id: string,
    @Body() body: unknown,
  ) {
    return this.quotes.decide(principal, id, decideApprovalRequestSchema.parse(body));
  }

  @Get('approvals/pending')
  @RequirePermission('quote.approve')
  async pending(@CurrentUser() principal: SecurityPrincipal) {
    return this.quotes.pendingApprovals(principal);
  }

  /** A signed URL for the rendered PDF of this version. */
  @Get('quotes/:id/pdf')
  @RequirePermission('quote.read')
  async pdf(@CurrentUser() principal: SecurityPrincipal, @Param('id') id: string) {
    return this.quotes.pdfUrl(principal, id);
  }

  @Get('quotes/:id/preview.png')
  @RequirePermission('quote.read')
  @Header('Content-Type', 'image/png')
  async preview(@CurrentUser() principal: SecurityPrincipal, @Param('id') id: string) {
    return new StreamableFile(await this.quotes.previewPng(principal, id));
  }

  /** FR-07.5 (minimal): merge a SOW template from this quote and render it. */
  @Post('quotes/:id/proposal')
  @RequirePermission('quote.write')
  async proposal(
    @CurrentUser() principal: SecurityPrincipal,
    @Param('id') id: string,
    @Body() body: unknown,
  ) {
    const input = renderProposalRequestSchema.parse(body ?? {});
    return this.proposals.renderSow(principal, id, input.templateKey);
  }
}
