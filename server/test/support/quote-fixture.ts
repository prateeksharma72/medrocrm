import { deflateSync } from 'node:zlib';
import { AuditWriter } from '../../src/shared-kernel/audit/audit.writer.js';
import type { Uuid } from '../../src/shared-kernel/ids/uuidv7.js';
import { UserService } from '../../src/modules/identity/internal/service/user.service.js';
import {
  LocalBreachChecker,
  PasswordService,
} from '../../src/modules/identity/internal/service/password.service.js';
import { SessionService } from '../../src/modules/identity/internal/service/session.service.js';
import { ConfigurationService } from '../../src/modules/admin/internal/service/configuration.service.js';
import { AttachmentService } from '../../src/modules/activity/internal/service/attachment.service.js';
import { SubscriptionService } from '../../src/modules/account/internal/service/subscription.service.js';
import { PriceBookService } from '../../src/modules/quote/internal/service/price-book.service.js';
import { QuoteService } from '../../src/modules/quote/internal/service/quote.service.js';
import { ProposalService } from '../../src/modules/quote/internal/service/proposal.service.js';
import { QuoteEventHandlers } from '../../src/modules/quote/internal/jobs/quote.handlers.js';
import type { PdfRenderer } from '../../src/modules/quote/dto/pdf.contract.js';
import { NotificationService } from '../../src/modules/notification/internal/service/notification.service.js';
import { NotificationEventHandlers } from '../../src/modules/notification/internal/jobs/notification.handlers.js';
import { buildAccountHarness, type AccountHarness } from './account-fixture.js';
import { FakeStorage } from './activity-fixture.js';

/**
 * The `quote` module against the real database, on top of the Day 3 harness.
 *
 * Mirrors `quote.module.ts`. The renderer is a recording fake by default —
 * Chromium adds a second per render and proves nothing about quote rules — and
 * `buildQuoteHarness({ renderer })` swaps the real one in for the rendering test.
 *
 * `subscriptions` here is constructed WITH the price book, the way the
 * composition root binds `PLAN_PRICING`, so FR-07.1's "MRR reads from the price
 * table" is tested through the object that ships.
 */
export const PRODUCT = {
  seniorJava: '01900000-0021-7000-8000-000000000001' as Uuid,
  devops: '01900000-0021-7000-8000-000000000002' as Uuid,
  landingSite: '01900000-0021-7000-8000-000000000004' as Uuid,
  mvp: '01900000-0021-7000-8000-000000000005' as Uuid,
  retainer: '01900000-0021-7000-8000-000000000006' as Uuid,
  growthPlan: '01900000-0021-7000-8000-000000000011' as Uuid,
  foundingPlan: '01900000-0021-7000-8000-000000000012' as Uuid,
  implementation: '01900000-0021-7000-8000-000000000013' as Uuid,
} as const;

/** A one-page PDF-shaped byte string, so storage and filenames are exercised. */
export class RecordingRenderer implements PdfRenderer {
  readonly rendered: string[] = [];

  async render(html: string): Promise<Uint8Array> {
    this.rendered.push(html);
    return new Uint8Array(Buffer.from(`%PDF-1.4\n% fake ${html.length}\n%%EOF`));
  }

  async screenshotFirstPage(html: string): Promise<Uint8Array> {
    this.rendered.push(html);
    return new Uint8Array(deflateSync(Buffer.from(html)));
  }

  async close(): Promise<void> {}
}

export interface QuoteHarness extends AccountHarness {
  readonly priceBook: PriceBookService;
  readonly quotes: QuoteService;
  readonly proposals: ProposalService;
  readonly quoteHandlers: QuoteEventHandlers;
  readonly pricedSubscriptions: SubscriptionService;
  readonly storage: FakeStorage;
  readonly renderer: PdfRenderer;
  readonly notificationHandlers: NotificationEventHandlers;
}

export function buildQuoteHarness(options: { renderer?: PdfRenderer } = {}): QuoteHarness {
  const base = buildAccountHarness();
  const audit = new AuditWriter();
  const users = new UserService(
    base.db,
    new PasswordService(new LocalBreachChecker()),
    new SessionService(base.db),
    audit,
  );
  const configuration = new ConfigurationService(base.db, audit);
  const storage = new FakeStorage();
  const attachments = new AttachmentService(base.db, base.access, storage);
  const renderer = options.renderer ?? new RecordingRenderer();

  const priceBook = new PriceBookService(base.db, base.access);
  const quotes = new QuoteService(
    base.db,
    audit,
    base.access,
    users,
    configuration,
    base.accounts,
    base.contacts,
    base.opportunities,
    attachments,
    priceBook,
    renderer,
  );

  return {
    ...base,
    priceBook,
    quotes,
    proposals: new ProposalService(base.db, quotes, attachments, renderer),
    quoteHandlers: new QuoteEventHandlers(quotes),
    pricedSubscriptions: new SubscriptionService(base.db, audit, base.access, priceBook),
    storage,
    renderer,
    notificationHandlers: new NotificationEventHandlers(new NotificationService(base.db, base.redis)),
    close: async () => {
      await renderer.close();
      await base.close();
    },
  };
}
