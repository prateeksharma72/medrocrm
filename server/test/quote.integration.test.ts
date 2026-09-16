import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DomainEventType, type DomainEventEnvelope } from '@medro/shared';
import { newId, type Uuid } from '../src/shared-kernel/ids/uuidv7.js';
import type { SecurityPrincipal } from '../src/shared-kernel/security/principal.js';
import type { EventHandler } from '../src/shared-kernel/outbox/consumer.js';
import { PRICING } from '../src/modules/account/internal/domain/pricing.js';
import {
  createQuoteRequestSchema,
  decideApprovalRequestSchema,
} from '../src/modules/quote/dto/quote.dto.js';
import { asSuperuser, asUser, ROLE, seedUser } from './support/identity-fixture.js';
import { accountInput, SEEDED_TENANT, STAGE, TERRITORY } from './support/account-fixture.js';
import { buildQuoteHarness, PRODUCT, type QuoteHarness } from './support/quote-fixture.js';

/**
 * FR-07.1 to FR-07.5 — price book, tax and currency, the quote builder,
 * approval, and the minimal proposal.
 *
 * Every price asserted here is the SEEDED price book, so a test passing here is
 * testing the configuration that ships.
 */
describe('quote: price book, builder, approval', () => {
  let h: QuoteHarness;
  let manager: Uuid;
  let approver: Uuid;
  let rep: Uuid;
  let managerP: SecurityPrincipal;
  let approverP: SecurityPrincipal;
  let repP: SecurityPrincipal;

  const principalOf = async (userId: Uuid): Promise<SecurityPrincipal> => {
    const loaded = await asUser(userId, () => h.access.loadPrincipal(userId, newId()));
    if (!loaded) throw new Error('no principal');
    return loaded;
  };

  const deal = async (
    country: 'IN' | 'AE' | 'US' = 'IN',
  ): Promise<{ accountId: string; opportunityId: string }> => {
    const account = await asUser(manager, () =>
      h.accounts.create(
        managerP,
        accountInput({
          name: `Quote Co ${country}`,
          hqCountry: country,
          territoryId: country === 'AE' ? TERRITORY.uae : TERRITORY.india,
        }),
      ),
    );
    const created = await asUser(manager, () =>
      h.opportunities.create(managerP, {
        name: 'Quoted build',
        accountId: account.accountId!,
        pipelineKey: 'services',
        businessLine: 'services',
        amount: 50_000,
      } as Parameters<typeof h.opportunities.create>[1]),
    );
    return { accountId: account.accountId!, opportunityId: created.opportunityId };
  };

  /** Five senior-Java days — ₹90,000, under every approval threshold. */
  const smallQuote = (opportunityId: string, extra: Record<string, unknown> = {}) =>
    asUser(manager, () =>
      h.quotes.create(managerP, {
        opportunityId,
        lines: [{ productId: PRODUCT.seniorJava, quantity: 5 }],
        ...extra,
      }),
    );

  const outboxEvent = async (type: string, quoteId: string): Promise<DomainEventEnvelope> => {
    const result = await asSuperuser((client) =>
      client.query<{ id: string; payload: Record<string, unknown>; aggregate_id: string }>(
        `SELECT id, payload, aggregate_id FROM outbox
          WHERE event_type = $1 AND payload->>'quoteId' = $2
          ORDER BY created_at DESC LIMIT 1`,
        [type, quoteId],
      ),
    );
    const row = result.rows[0];
    if (!row) throw new Error(`no ${type} for ${quoteId}`);
    return {
      id: row.id as Uuid,
      type,
      occurredAt: new Date().toISOString(),
      tenantId: SEEDED_TENANT,
      aggregateType: 'quote',
      aggregateId: row.aggregate_id as Uuid,
      actorId: manager,
      correlationId: newId(),
      causationId: null,
      payload: row.payload,
    };
  };

  const deliver = (handlers: Record<string, EventHandler>, event: DomainEventEnvelope) =>
    asUser(manager, () =>
      h.db.transaction('test.deliver', (tx) => handlers[event.type]!(event, tx)),
    );

  beforeAll(async () => {
    h = buildQuoteHarness();
    manager = await seedUser({
      email: `quote.manager.${newId().slice(-8)}@medro.test`,
      roleId: ROLE.salesManager,
    });
    approver = await seedUser({
      email: `quote.approver.${newId().slice(-8)}@medro.test`,
      roleId: ROLE.salesManager,
    });
    rep = await seedUser({
      email: `quote.rep.${newId().slice(-8)}@medro.test`,
      roleId: ROLE.salesRep,
    });
    managerP = await principalOf(manager);
    approverP = await principalOf(approver);
    repP = await principalOf(rep);
  });

  afterAll(async () => {
    await h?.close();
  });

  // --- FR-07.1 price book ----------------------------------------------------

  it('FR-07.1: the price book carries both families with their seeded products', async () => {
    const book = await asUser(manager, () => h.priceBook.list(managerP));
    const codes = book.map((p) => p.code);

    expect(codes).toEqual(
      expect.arrayContaining([
        'SVC-JAVA-SR',
        'SVC-DEVOPS',
        'SVC-ML',
        'SVC-PKG-SITE',
        'SVC-PKG-MVP',
        'SVC-RETAINER',
        'MW-PLAN-GROWTH',
        'MW-PLAN-FOUNDING',
      ]),
    );
    expect(new Set(book.map((p) => p.family))).toEqual(new Set(['services', 'medroworks']));

    const growth = book.find((p) => p.code === 'MW-PLAN-GROWTH')!;
    const inr = growth.prices.find((p) => p.currency === 'INR')!;
    expect(inr.amount).toBe(PRICING.BASE_RATE);
    expect(inr.minAmount).toBe(PRICING.MINIMUM_MRR);
    expect(inr.tiers).toEqual([
      { minQuantity: PRICING.VOLUME_BREAK_AT, amount: PRICING.VOLUME_BREAK_RATE },
    ]);
  });

  it('FR-07.1: the Growth plan applies the volume tier at 150 employees', async () => {
    const below = await asUser(manager, () =>
      h.priceBook.priceFor({
        employeeCount: PRICING.VOLUME_BREAK_AT - 1,
        foundingPartner: false,
      }),
    );
    const at = await asUser(manager, () =>
      h.priceBook.priceFor({ employeeCount: PRICING.VOLUME_BREAK_AT, foundingPartner: false }),
    );

    expect(below.ratePerEmployee).toBe(PRICING.BASE_RATE);
    expect(at.ratePerEmployee).toBe(PRICING.VOLUME_BREAK_RATE);
    expect(at.mrr).toBe(PRICING.VOLUME_BREAK_AT * PRICING.VOLUME_BREAK_RATE);
  });

  it('FR-07.1: subscription MRR is read from the price table, not constants', async () => {
    const { accountId } = await deal();
    const growthPrice = await asSuperuser((client) =>
      client.query<{ id: string }>(
        `SELECT pr.id FROM price pr JOIN product p ON p.id = pr.product_id
          WHERE p.code = 'MW-PLAN-GROWTH' AND pr.currency = 'INR'
            AND pr.effective_to IS NULL AND pr.tenant_id = $1`,
        [SEEDED_TENANT],
      ),
    );

    const priced = await asUser(manager, () =>
      h.priceBook.priceFor({ employeeCount: 10, foundingPartner: false }),
    );
    expect(priced.priceId).toBe(growthPrice.rows[0]!.id);
    expect(priced.basis).toBe('minimum');

    const created = await asUser(manager, () =>
      h.pricedSubscriptions.create(managerP, {
        accountId,
        plan: 'growth',
        employeeCount: 100,
        startDate: '2026-01-01',
      }),
    );
    expect(created.mrr).toBe(100 * PRICING.BASE_RATE);
  });

  it('FR-07.1: prices are versioned — a date before effective_from finds no price', async () => {
    await expect(
      asUser(manager, () =>
        h.priceBook.resolveLine(PRODUCT.seniorJava, 'INR', 1, '2025-06-01'),
      ),
    ).rejects.toMatchObject({
      fieldErrors: [expect.objectContaining({ code: 'no_price_in_currency', detail: expect.stringMatching(/no INR price on 2025-06-01/) })],
    });

    const current = await asUser(manager, () =>
      h.priceBook.resolveLine(PRODUCT.seniorJava, 'INR', 1, '2026-06-01'),
    );
    expect(current.unitRate).toBe(18_000);
  });

  it('FR-07.1: a product with no price in the currency is refused, not converted', async () => {
    await expect(
      asUser(manager, () => h.priceBook.resolveLine(PRODUCT.foundingPlan, 'AED', 1)),
    ).rejects.toMatchObject({
      fieldErrors: [expect.objectContaining({ code: 'no_price_in_currency', detail: expect.stringMatching(/no AED price/) })],
    });
  });

  // --- FR-07.2 currency and tax ---------------------------------------------

  it('FR-07.2: an Indian customer is quoted in INR with GST 18% split CGST/SGST', async () => {
    const { opportunityId } = await deal('IN');
    const created = await smallQuote(opportunityId);

    expect(created.totals.subtotal).toBe(90_000);
    expect(created.totals.taxAmount).toBe(16_200);
    expect(created.totals.taxBreakdown.map((t) => [t.name, t.amount])).toEqual([
      ['CGST', 8_100],
      ['SGST', 8_100],
    ]);
    expect(created.totals.totalAmount).toBe(106_200);

    const quote = await asUser(manager, () => h.quotes.get(managerP, created.quoteId));
    expect(quote.currency).toBe('INR');
  });

  it('FR-07.2: a UAE account defaults to AED with VAT 5%', async () => {
    const { opportunityId } = await deal('AE');
    const created = await smallQuote(opportunityId);
    const quote = await asUser(manager, () => h.quotes.get(managerP, created.quoteId));

    expect(quote.currency).toBe('AED');
    expect(quote.subtotal).toBe(5 * 850);
    expect(quote.taxAmount).toBe(212.5);
    expect(quote.totalAmount).toBe(4_462.5);
    // INR base, snapshotted with the rate in force when the quote was built.
    // Read back rather than assumed: other suites add AED rates to the shared
    // database, and "today's rate" is exactly what the quote should use.
    const fx = await asSuperuser(async (client) =>
      Number((await client.query<{ fx_rate: string }>(`SELECT fx_rate FROM quote WHERE id = $1`, [created.quoteId])).rows[0]!.fx_rate),
    );
    expect(fx).toBeGreaterThan(1);
    expect(quote.totalAmountBase).toBeCloseTo(4_462.5 * fx, 2);
  });

  it('FR-07.2: a US customer is quoted in USD with no tax', async () => {
    const { opportunityId } = await deal('US');
    const created = await smallQuote(opportunityId);
    const quote = await asUser(manager, () => h.quotes.get(managerP, created.quoteId));

    expect(quote.currency).toBe('USD');
    expect(quote.taxAmount).toBe(0);
    expect(quote.totalAmount).toBe(5 * 230);
  });

  it('FR-07.2: tax-inclusive display extracts tax from the entered rates', async () => {
    const { opportunityId } = await deal('IN');
    const created = await smallQuote(opportunityId, { taxInclusive: true });

    expect(created.totals.totalAmount).toBe(90_000);
    expect(created.totals.netAmount + created.totals.taxAmount).toBeCloseTo(90_000, 2);
    expect(created.totals.taxAmount).toBeCloseTo(13_728.81, 2);
  });

  // --- FR-07.3 builder, versions, send --------------------------------------

  it('FR-07.1: the list returns the quotes a user may see, newest first', async () => {
    const { opportunityId } = await deal();
    const created = await asUser(manager, () =>
      h.quotes.create(managerP, { opportunityId, lines: [{ productId: PRODUCT.seniorJava, quantity: 1 }] }),
    );

    // Manager scope and owner scope build different SQL, and a placeholder that
    // is not a placeholder fails only at runtime: the list answered 500 on every
    // call until this was covered.
    const all = await asUser(manager, () => h.quotes.list(managerP, {}));
    expect(all.items.map((quote) => quote.id)).toContain(created.quoteId);

    const asRep = await asUser(rep, () => h.quotes.list(repP, { limit: 5 }));
    expect(asRep.items.map((quote) => quote.id)).not.toContain(created.quoteId);

    const drafts = await asUser(manager, () => h.quotes.list(managerP, { status: 'draft' }));
    expect(drafts.items.every((quote) => quote.status === 'draft')).toBe(true);
    expect(drafts.items.map((quote) => quote.id)).toContain(created.quoteId);
  });

  it('FR-07.3: a quote carries lines, discounts, validity, terms and milestones', async () => {
    const { opportunityId } = await deal('IN');
    const created = await asUser(manager, () =>
      h.quotes.create(managerP, {
        opportunityId,
        discountPct: 5,
        validUntil: '2026-12-31',
        paymentTerms: 'Net 30',
        notes: 'Two-sprint engagement',
        terms: 'Standard MSA applies.',
        milestones: [
          { name: 'Kick-off', percent: 40 },
          { name: 'Delivery', percent: 60 },
        ],
        lines: [
          { productId: PRODUCT.seniorJava, quantity: 10, discountPct: 10 },
          { description: 'Travel', quantity: 1, unitRate: 12_000, taxable: false },
        ],
      }),
    );

    const quote = await asUser(manager, () => h.quotes.get(managerP, created.quoteId));
    expect(quote.number).toMatch(/^QUO-\d{4}-\d{4}$/);
    expect(quote.version).toBe(1);
    expect(quote.lines).toHaveLength(2);
    expect(quote.lines[0]!.lineTotal).toBe(162_000);
    expect(quote.subtotal).toBe(174_000);
    expect(quote.discountAmount).toBe(8_700);
    expect(quote.validUntil).toBe('2026-12-31');
    expect(quote.paymentTerms).toBe('Net 30');
    expect(quote.milestones).toHaveLength(2);
  });

  it('FR-07.3: milestones that do not add to 100% are rejected', () => {
    const parsed = createQuoteRequestSchema.safeParse({
      opportunityId: newId(),
      lines: [{ productId: newId(), quantity: 1 }],
      milestones: [{ name: 'Only', percent: 90 }],
    });
    expect(parsed.success).toBe(false);
  });

  it('FR-07.3: editing a sent quote creates version 2 and leaves version 1 read-only', async () => {
    const { opportunityId } = await deal('IN');
    const created = await smallQuote(opportunityId);
    const sent = await asUser(manager, () => h.quotes.send(managerP, created.quoteId));
    expect(sent.status).toBe('sent');

    const edited = await asUser(manager, () =>
      h.quotes.update(managerP, created.quoteId, {
        lines: [{ productId: PRODUCT.seniorJava, quantity: 6 }],
      }),
    );
    expect(edited.newVersion).toBe(true);
    expect(edited.version).toBe(2);
    expect(edited.quoteId).not.toBe(created.quoteId);

    const v1 = await asUser(manager, () => h.quotes.get(managerP, created.quoteId));
    expect(v1.status).toBe('sent');
    expect(v1.subtotal).toBe(90_000);

    await asUser(manager, () => h.quotes.send(managerP, edited.quoteId));
    const superseded = await asUser(manager, () => h.quotes.get(managerP, created.quoteId));
    expect(superseded.status).toBe('superseded');
    await expect(
      asUser(manager, () => h.quotes.update(managerP, created.quoteId, { notes: 'x' })),
    ).rejects.toThrow(/read-only/);
  });

  it('FR-07.3: sending sets the deal amount and moves it to Proposal Sent', async () => {
    const { opportunityId } = await deal('IN');
    const created = await smallQuote(opportunityId);
    await asUser(manager, () => h.quotes.send(managerP, created.quoteId));

    await deliver(
      h.pipelineHandlers.handlers(),
      await outboxEvent(DomainEventType.QuoteSent, created.quoteId),
    );

    const updated = await asUser(manager, () => h.opportunities.get(managerP, opportunityId));
    expect(Number(updated.amount)).toBe(106_200);
    expect(updated.stageId).toBe(STAGE.servicesProposal);
  });

  it("FR-07.3: an older version's late QuoteSent does not overwrite the latest amount", async () => {
    const { opportunityId } = await deal('IN');
    const v1 = await smallQuote(opportunityId);
    await asUser(manager, () => h.quotes.send(managerP, v1.quoteId));
    const v1Event = await outboxEvent(DomainEventType.QuoteSent, v1.quoteId);

    const v2 = await asUser(manager, () =>
      h.quotes.update(managerP, v1.quoteId, {
        lines: [{ productId: PRODUCT.seniorJava, quantity: 10 }],
      }),
    );
    await asUser(manager, () => h.quotes.send(managerP, v2.quoteId));
    const v2Event = await outboxEvent(DomainEventType.QuoteSent, v2.quoteId);

    await deliver(h.pipelineHandlers.handlers(), v2Event);
    await deliver(h.pipelineHandlers.handlers(), v1Event);

    const updated = await asUser(manager, () => h.opportunities.get(managerP, opportunityId));
    expect(Number(updated.amount)).toBe(212_400);
  });

  it('FR-07.3: the PDF renders in the worker, is stored once, and pins the version', async () => {
    const { opportunityId } = await deal('IN');
    const created = await smallQuote(opportunityId);
    await asUser(manager, () => h.quotes.send(managerP, created.quoteId));
    const event = await outboxEvent(DomainEventType.QuoteSent, created.quoteId);
    const storedBefore = h.storage.stored.size;

    await deliver(h.quoteHandlers.handlers(), event);
    await deliver(h.quoteHandlers.handlers(), event);

    const quote = await asUser(manager, () => h.quotes.get(managerP, created.quoteId));
    expect(quote.hasPdf).toBe(true);
    // Redelivery does not render a second copy.
    expect(h.storage.stored.size).toBe(storedBefore + 1);

    const files = await asSuperuser((client) =>
      client.query<{ filename: string }>(
        `SELECT a.filename FROM attachment a JOIN quote q ON q.pdf_attachment_id = a.id
          WHERE q.id = $1`,
        [created.quoteId],
      ),
    );
    expect(files.rows[0]!.filename).toBe(`${quote.number}-v1.pdf`);

    const url = await asUser(manager, () => h.quotes.pdfUrl(managerP, created.quoteId));
    expect(url.url).toContain('storage.test');

    const html = await asUser(manager, () => h.quotes.html(created.quoteId));
    expect(html).toContain('CGST');
    expect(html).toContain(quote.number);
  });

  // --- FR-07.4 approval ------------------------------------------------------

  it('FR-07.4: a discount above 15% goes to approval and cannot be sent', async () => {
    const { opportunityId } = await deal('IN');
    const created = await smallQuote(opportunityId, { discountPct: 20 });

    const result = await asUser(manager, () => h.quotes.send(managerP, created.quoteId));
    expect(result.status).toBe('pending_approval');
    expect(result.triggers.map((t) => t.reason)).toEqual(['discount']);

    await expect(
      asUser(manager, () => h.quotes.send(managerP, created.quoteId)),
    ).rejects.toThrow(/awaiting approval/);

    const submitted = await outboxEvent(
      DomainEventType.QuoteSubmittedForApproval,
      created.quoteId,
    );
    expect(submitted.payload.requesterId).toBe(manager);
  });

  it('FR-07.4: a line discount above 15% also needs approval', async () => {
    const { opportunityId } = await deal('IN');
    const created = await asUser(manager, () =>
      h.quotes.create(managerP, {
        opportunityId,
        lines: [{ productId: PRODUCT.seniorJava, quantity: 5, discountPct: 16 }],
      }),
    );
    const result = await asUser(manager, () => h.quotes.send(managerP, created.quoteId));
    expect(result.status).toBe('pending_approval');
  });

  it('FR-07.4: a Services quote above ₹10L needs approval', async () => {
    const { opportunityId } = await deal('IN');
    const created = await asUser(manager, () =>
      h.quotes.create(managerP, {
        opportunityId,
        lines: [{ productId: PRODUCT.mvp, quantity: 1 }],
      }),
    );
    const result = await asUser(manager, () => h.quotes.send(managerP, created.quoteId));
    expect(result.status).toBe('pending_approval');
    expect(result.triggers.map((t) => t.reason)).toEqual(['amount']);
  });

  it('FR-07.4: the requester cannot approve their own quote', async () => {
    const { opportunityId } = await deal('IN');
    const created = await smallQuote(opportunityId, { discountPct: 20 });
    await asUser(manager, () => h.quotes.send(managerP, created.quoteId));

    await expect(
      asUser(manager, () =>
        h.quotes.decide(managerP, created.quoteId, { decision: 'approve' }),
      ),
    ).rejects.toThrow(/approval you requested/);
  });

  it('FR-07.4: a rep has no approve permission', async () => {
    await expect(
      asUser(rep, () => h.quotes.decide(repP, newId(), { decision: 'approve' })),
    ).rejects.toThrow(/permission/);
  });

  it('FR-07.4: a manager approves, the requester is told, and the quote can be sent', async () => {
    const { opportunityId } = await deal('IN');
    const created = await smallQuote(opportunityId, { discountPct: 20 });
    await asUser(manager, () => h.quotes.send(managerP, created.quoteId));

    const pending = await asUser(approver, () => h.quotes.pendingApprovals(approverP));
    expect(pending.map((p) => p.quoteId)).toContain(created.quoteId);

    const decided = await asUser(approver, () =>
      h.quotes.decide(approverP, created.quoteId, { decision: 'approve', comment: 'ok' }),
    );
    expect(decided.status).toBe('approved');

    const approved = await outboxEvent(DomainEventType.QuoteApproved, created.quoteId);
    expect(approved.payload.requesterId).toBe(manager);
    expect(approved.payload.approverId).toBe(approver);

    const sent = await asUser(manager, () => h.quotes.send(managerP, created.quoteId));
    expect(sent.status).toBe('sent');

    const audit = await asSuperuser((client) =>
      client.query(
        `SELECT 1 FROM audit_event WHERE object_type = 'quote' AND object_id = $1`,
        [created.quoteId],
      ),
    );
    expect(audit.rowCount).toBeGreaterThanOrEqual(4);
  });

  it('FR-07.4: a rejection needs a comment and returns the quote for editing', async () => {
    expect(decideApprovalRequestSchema.safeParse({ decision: 'reject' }).success).toBe(false);

    const { opportunityId } = await deal('IN');
    const created = await smallQuote(opportunityId, { discountPct: 25 });
    await asUser(manager, () => h.quotes.send(managerP, created.quoteId));

    await asUser(approver, () =>
      h.quotes.decide(approverP, created.quoteId, {
        decision: 'reject',
        comment: 'Keep it at 15%',
      }),
    );
    const rejected = await outboxEvent(DomainEventType.QuoteRejected, created.quoteId);
    expect(rejected.payload.comment).toBe('Keep it at 15%');

    await expect(
      asUser(manager, () => h.quotes.send(managerP, created.quoteId)),
    ).rejects.toThrow(/rejected/);

    const edited = await asUser(manager, () =>
      h.quotes.update(managerP, created.quoteId, { discountPct: 15 }),
    );
    expect(edited.newVersion).toBe(false);
    const resent = await asUser(manager, () => h.quotes.send(managerP, created.quoteId));
    expect(resent.status).toBe('sent');
  });

  it('FR-07.4: editing an approved quote sends it back through approval', async () => {
    const { opportunityId } = await deal('IN');
    const created = await smallQuote(opportunityId, { discountPct: 20 });
    await asUser(manager, () => h.quotes.send(managerP, created.quoteId));
    await asUser(approver, () =>
      h.quotes.decide(approverP, created.quoteId, { decision: 'approve' }),
    );

    await asUser(manager, () =>
      h.quotes.update(managerP, created.quoteId, { discountPct: 30 }),
    );
    const result = await asUser(manager, () => h.quotes.send(managerP, created.quoteId));
    expect(result.status).toBe('pending_approval');
  });

  it('FR-07.4: approvers are notified of a request and the requester of the decision', async () => {
    const { opportunityId } = await deal('IN');
    const created = await smallQuote(opportunityId, { discountPct: 20 });
    await asUser(manager, () => h.quotes.send(managerP, created.quoteId));

    const submitted = await outboxEvent(DomainEventType.QuoteSubmittedForApproval, created.quoteId);
    expect(submitted.payload.approverIds).toContain(approver);
    expect(submitted.payload.approverIds).not.toContain(manager);
    await deliver(h.notificationHandlers.handlers(), submitted);

    await asUser(approver, () =>
      h.quotes.decide(approverP, created.quoteId, { decision: 'reject', comment: 'Too deep' }),
    );
    await deliver(
      h.notificationHandlers.handlers(),
      await outboxEvent(DomainEventType.QuoteRejected, created.quoteId),
    );

    const rows = await asSuperuser((client) =>
      client.query<{ user_id: string; event_type: string; body: string | null }>(
        `SELECT user_id, event_type, body FROM notification WHERE related_id = $1 ORDER BY created_at`,
        [opportunityId],
      ),
    );
    expect(rows.rows).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ user_id: approver, event_type: 'quote.approval_requested' }),
        expect.objectContaining({ user_id: manager, event_type: 'quote.rejected', body: 'Too deep' }),
      ]),
    );
  });

  // --- FR-07.5 proposal (minimal) ------------------------------------------

  it('FR-07.5: a SOW merges quote fields, escapes them, and reports gaps', async () => {
    const { opportunityId } = await deal('IN');
    const created = await smallQuote(opportunityId, { notes: '<script>alert(1)</script>' });
    const renderer = h.renderer as unknown as { rendered: string[] };
    const before = renderer.rendered.length;

    const result = await asUser(manager, () =>
      h.proposals.renderSow(managerP, created.quoteId, 'services_sow'),
    );

    expect(result.attachmentId).toBeTruthy();
    const html = renderer.rendered[before]!;
    expect(html).not.toContain('<script>');
    expect(html).toContain('&lt;script&gt;');
    expect(result.missingFields).toContain('quote.validUntil');
  });
});

/**
 * ADR-10 — the real renderer, on a real quote row. Separate describe so the
 * rules above stay fast; this one launches Chromium once.
 *
 * Set QUOTE_PNG_OUT to keep the first page as a PNG.
 */
describe('quote: Chromium rendering', () => {
  it('FR-07.3: a quote renders to a real PDF and a first-page PNG', async () => {
    const { ChromiumPdfRenderer } = await import(
      '../src/modules/quote/internal/adapter/chromium-pdf.renderer.js'
    );
    const { writeFile } = await import('node:fs/promises');
    const renderer = new ChromiumPdfRenderer();
    const q = buildQuoteHarness({ renderer });

    try {
      const user = await seedUser({
        email: `quote.render.${newId().slice(-8)}@medro.test`,
        roleId: ROLE.salesManager,
      });
      const principal = (await asUser(user, () => q.access.loadPrincipal(user, newId())))!;
      const account = await asUser(user, () =>
        q.accounts.create(principal, accountInput({ name: 'Northwind Logistics Pvt Ltd', hqCountry: 'IN' })),
      );
      const opp = await asUser(user, () =>
        q.opportunities.create(principal, {
          name: 'Fleet platform rebuild',
          accountId: account.accountId!,
          pipelineKey: 'services',
          businessLine: 'services',
          amount: 500_000,
        } as Parameters<typeof q.opportunities.create>[1]),
      );
      const created = await asUser(user, () =>
        q.quotes.create(principal, {
          opportunityId: opp.opportunityId,
          discountPct: 5,
          validUntil: '2026-10-31',
          paymentTerms: 'Net 30 from invoice date',
          notes: 'Two engineers for a six-week discovery and build sprint.',
          terms: 'Governed by the Master Services Agreement dated 1 April 2026.',
          milestones: [
            { name: 'Kick-off', percent: 30 },
            { name: 'Beta handover', percent: 40 },
            { name: 'Go-live', percent: 30 },
          ],
          lines: [
            { productId: PRODUCT.seniorJava, quantity: 20 },
            { productId: PRODUCT.devops, quantity: 10, discountPct: 10 },
            { productId: PRODUCT.landingSite, quantity: 1 },
          ],
        }),
      );

      const html = await asUser(user, () => q.quotes.html(created.quoteId));
      const pdf = await renderer.render(html);
      const png = await renderer.screenshotFirstPage(html);

      expect(Buffer.from(pdf.slice(0, 5)).toString()).toBe('%PDF-');
      expect(Buffer.from(png.slice(1, 4)).toString()).toBe('PNG');

      if (process.env.QUOTE_PNG_OUT) {
        await writeFile(process.env.QUOTE_PNG_OUT, png);
        await writeFile(process.env.QUOTE_PNG_OUT.replace(/\.png$/, '.pdf'), pdf);
      }
    } finally {
      await q.close();
    }
  }, 60_000);
});
