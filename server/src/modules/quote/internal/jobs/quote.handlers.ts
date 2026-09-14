import { Injectable } from '@nestjs/common';
import { DomainEventType } from '@medro/shared';
import type { EventHandler } from '../../../../shared-kernel/outbox/consumer.js';
import { QuoteService } from '../service/quote.service.js';

/**
 * What `cg-quote` does (FR-07.3, ADR-10).
 *
 * Rendering happens in the worker, off the request path, driven by the event —
 * CLAUDE.md forbids enqueueing work straight from a request handler, and a
 * Chromium render inside the send request would hold it open for a second.
 *
 * Idempotent: `renderPdf` skips a version that already has its PDF.
 */
@Injectable()
export class QuoteEventHandlers {
  constructor(private readonly quotes: QuoteService) {}

  handlers(): Record<string, EventHandler> {
    return {
      [DomainEventType.QuoteSent]: this.onQuoteSent,
    };
  }

  private readonly onQuoteSent: EventHandler = async (event) => {
    const quoteId = event.payload.quoteId;
    if (typeof quoteId !== 'string') return;
    await this.quotes.renderPdf(quoteId);
  };
}
