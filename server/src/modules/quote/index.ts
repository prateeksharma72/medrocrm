/**
 * Public surface of the `quote` module — FR-07.
 *
 * Owns: Price, PriceTier, TaxRule, Quote, QuoteLine, ApprovalRule,
 *       QuoteApproval, ProposalTemplate — and extends `product` into a price
 *       book.
 * Publishes: QuoteSent, QuoteApproved, QuoteRejected,
 *            QuoteSubmittedForApproval.
 * Consumes:  QuoteSent (to render the PDF in the worker).
 *
 * `PriceBookService` implements `account`'s `PlanPricing` port, which is how
 * MedroWorks MRR now comes from the price table rather than constants.
 */
export { QuoteModule } from './internal/quote.module.js';
export { PriceBookService } from './internal/service/price-book.service.js';
export { QuoteService } from './internal/service/quote.service.js';
export { ProposalService, mergeTemplate } from './internal/service/proposal.service.js';
export { QuoteEventHandlers } from './internal/jobs/quote.handlers.js';
export { ChromiumPdfRenderer } from './internal/adapter/chromium-pdf.renderer.js';
export { PDF_RENDERER, type PdfRenderer } from './dto/pdf.contract.js';
export { renderQuoteHtml, type QuoteDocument } from './internal/domain/quote-template.js';
export {
  approvalTriggers,
  computeTotals,
  planPrice,
  resolveUnitRate,
} from './internal/domain/quote-math.js';
