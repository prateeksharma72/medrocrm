import { Inject, Injectable } from '@nestjs/common';
import { DomainEventType } from '@medro/shared';
import { AuditWriter } from '../../../../shared-kernel/audit/audit.writer.js';
import { TenantDb, type TenantTransaction } from '../../../../shared-kernel/db/tenant-db.js';
import {
  ConflictError,
  ForbiddenError,
  NotFoundError,
} from '../../../../shared-kernel/errors/problem.js';
import { newId, type Uuid } from '../../../../shared-kernel/ids/uuidv7.js';
import { publish } from '../../../../shared-kernel/outbox/publish.js';
import type { SecurityPrincipal } from '../../../../shared-kernel/security/principal.js';
import { requireTenantContext } from '../../../../shared-kernel/tenant/tenant-context.js';
import { AccessService, UserService } from '../../../identity/index.js';
import { ConfigurationService } from '../../../admin/index.js';
import { AccountService, ContactService } from '../../../account/index.js';
import { OpportunityService } from '../../../pipeline/index.js';
import { AttachmentService } from '../../../activity/index.js';
import { PDF_RENDERER, type PdfRenderer } from '../../dto/pdf.contract.js';
import {
  approvalTriggers,
  computeTotals,
  defaultsForCountry,
  effectiveDiscountPct,
  type ApprovalTrigger,
  type QuoteTotals,
} from '../domain/quote-math.js';
import { renderQuoteHtml, type QuoteDocument } from '../domain/quote-template.js';
import { PriceBookService, type TaxRule } from './price-book.service.js';

/**
 * Quotes (FR-07.2–07.4).
 *
 * The lifecycle, because every rule below hangs off it:
 *
 *   draft ──send──► (approval needed?) ──yes──► pending_approval ──approve──► approved ──send──► sent
 *                                        │                        └─reject──► rejected ──edit──► draft
 *                                        └──no──────────────────────────────────────────────────► sent
 *
 *   sent ──edit──► a NEW row, version+1, draft — the sent one stays read-only
 *                  until the new version is itself sent, and then it is superseded.
 *
 * Four decisions worth stating:
 *
 * **A sent quote is never edited in place.** What the customer received has to
 * stay reproducible — its PDF, its numbers, its terms — so an edit after sending
 * creates the next version and leaves the sent one untouched.
 *
 * **Editing an approved quote sends it back to draft.** The approval was for
 * those numbers. Letting a rep get 18% approved and then raise it to 30% before
 * sending would make the approval step decoration.
 *
 * **Nobody approves their own quote.** FR-07.4's approval exists to put a second
 * person between a rep and a discount; a manager quoting their own deal still
 * needs a different manager.
 *
 * **The opportunity amount is not written here.** `QuoteSent` carries the
 * totals and `pipeline` applies them to its own row (ADR-03), out-of-order safe.
 */
export interface QuoteLineInput {
  readonly productId?: string | null | undefined;
  readonly description?: string | null | undefined;
  readonly quantity: number;
  readonly unitRate?: number | null | undefined;
  readonly discountPct?: number | undefined;
  readonly taxable?: boolean | undefined;
}

export interface QuoteDraftInput {
  readonly contactId?: string | null | undefined;
  readonly currency?: string | undefined;
  readonly taxInclusive?: boolean | undefined;
  readonly discountPct?: number | undefined;
  readonly validUntil?: string | null | undefined;
  readonly paymentTerms?: string | null | undefined;
  readonly milestones?: ReadonlyArray<{ name: string; percent: number; due?: string | null | undefined }> | undefined;
  readonly notes?: string | null | undefined;
  readonly terms?: string | null | undefined;
  readonly lines?: readonly QuoteLineInput[] | undefined;
}

interface ResolvedLine {
  productId: string | null;
  priceId: string | null;
  description: string;
  unit: string | null;
  quantity: number;
  unitRate: number;
  discountPct: number;
  taxable: boolean;
}

interface QuoteRow {
  id: string;
  opportunity_id: string;
  account_id: string;
  contact_id: string | null;
  owner_id: string;
  number: string;
  version: number;
  status: string;
  currency: string;
  fx_rate: string;
  discount_pct: string;
  tax_rule_id: string | null;
  tax_inclusive: boolean;
  valid_until: string | null;
  payment_terms: string | null;
  milestones: Array<{ name: string; percent: number; due?: string | null }>;
  notes: string | null;
  terms: string | null;
  subtotal: string;
  discount_amount: string;
  net_amount: string;
  tax_amount: string;
  total_amount: string;
  total_amount_base: string;
  pdf_attachment_id: string | null;
  sent_at: Date | null;
  created_at: Date;
}

const QUOTE_COLUMNS = `id, opportunity_id, account_id, contact_id, owner_id, number,
  version, status, currency, fx_rate::text, discount_pct::text, tax_rule_id,
  tax_inclusive, valid_until::text, payment_terms, milestones, notes, terms,
  subtotal::text, discount_amount::text, net_amount::text, tax_amount::text,
  total_amount::text, total_amount_base::text, pdf_attachment_id, sent_at,
  created_at`;

@Injectable()
export class QuoteService {
  constructor(
    private readonly db: TenantDb,
    private readonly audit: AuditWriter,
    private readonly access: AccessService,
    private readonly users: UserService,
    private readonly configuration: ConfigurationService,
    private readonly accounts: AccountService,
    private readonly contacts: ContactService,
    private readonly opportunities: OpportunityService,
    private readonly attachments: AttachmentService,
    private readonly priceBook: PriceBookService,
    @Inject(PDF_RENDERER) private readonly renderer: PdfRenderer,
  ) {}

  // -------------------------------------------------------------------------
  // Building
  // -------------------------------------------------------------------------

  async create(
    principal: SecurityPrincipal,
    input: QuoteDraftInput & { opportunityId: string; lines: readonly QuoteLineInput[] },
  ): Promise<{ quoteId: Uuid; number: string; version: number; totals: QuoteTotals }> {
    this.access.requirePermission(principal, 'quote.write');

    const deal = await this.opportunities.get(principal, input.opportunityId);
    this.access.assertRecordVisible(principal, 'quote.write', {
      ownerId: deal.ownerId,
      ownerTeamId: deal.ownerTeamId,
    });
    if (deal.status !== 'open') {
      throw new ConflictError('A quote can only be raised on an open opportunity.');
    }

    const account = await this.accounts.byId(deal.accountId);
    if (!account) throw new NotFoundError('Account', deal.accountId);

    // FR-07.2: tax follows the CUSTOMER's country; currency defaults from it but
    // may be overridden — a UAE customer can be quoted in USD and still owes VAT.
    const defaults = defaultsForCountry(account.hqCountry);
    const currency = input.currency ?? defaults.currency;
    const tax = await this.priceBook.taxRuleFor(defaults.taxCountry);
    const lines = await this.resolveLines(input.lines, currency);

    return this.db.transaction('quote.create', async (tx) => {
      const quoteId = newId();
      const number = await this.nextNumber(tx);
      const totals = await this.writeQuote(tx, {
        id: quoteId,
        opportunityId: deal.id,
        accountId: deal.accountId,
        ownerId: deal.ownerId,
        number,
        version: 1,
        supersedesId: null,
        currency,
        tax,
        fields: input,
        lines,
      });

      await this.audit.write(tx, {
        action: 'create',
        objectType: 'quote',
        objectId: quoteId,
        after: { number, version: 1, currency, total: totals.totalAmount },
      });

      return { quoteId, number, version: 1, totals };
    });
  }

  /**
   * Edits a quote. A sent quote is never changed — the edit becomes version+1.
   */
  async update(
    principal: SecurityPrincipal,
    quoteId: string,
    patch: QuoteDraftInput,
  ): Promise<{ quoteId: string; version: number; newVersion: boolean; totals: QuoteTotals }> {
    this.access.requirePermission(principal, 'quote.write');
    const existing = await this.requireVisible(principal, quoteId, 'quote.write');

    switch (existing.status) {
      case 'pending_approval':
        throw new ConflictError(
          'This quote is awaiting approval. Wait for the decision before editing it.',
        );
      case 'superseded':
      case 'accepted':
      case 'declined':
      case 'expired':
        throw new ConflictError(`A ${existing.status} quote is read-only.`);
      default:
        break;
    }

    const currentLines = await this.linesOf(existing.id);
    const lines = patch.lines
      ? await this.resolveLines(patch.lines, patch.currency ?? existing.currency)
      : currentLines;
    const tax = existing.tax_rule_id
      ? await this.priceBook.taxRuleById(existing.tax_rule_id)
      : null;

    const merged: QuoteDraftInput = {
      contactId: patch.contactId !== undefined ? patch.contactId : existing.contact_id,
      taxInclusive: patch.taxInclusive ?? existing.tax_inclusive,
      discountPct: patch.discountPct ?? Number(existing.discount_pct),
      validUntil: patch.validUntil !== undefined ? patch.validUntil : existing.valid_until,
      paymentTerms:
        patch.paymentTerms !== undefined ? patch.paymentTerms : existing.payment_terms,
      milestones: patch.milestones ?? existing.milestones,
      notes: patch.notes !== undefined ? patch.notes : existing.notes,
      terms: patch.terms !== undefined ? patch.terms : existing.terms,
    };

    return this.db.transaction('quote.update', async (tx) => {
      if (existing.status === 'sent') {
        // Version the edit. The sent row keeps exactly what the customer saw.
        const nextId = newId();
        const totals = await this.writeQuote(tx, {
          id: nextId,
          opportunityId: existing.opportunity_id,
          accountId: existing.account_id,
          ownerId: existing.owner_id,
          number: existing.number,
          version: existing.version + 1,
          supersedesId: existing.id,
          currency: patch.currency ?? existing.currency,
          tax,
          fields: merged,
          lines,
        });

        await this.audit.write(tx, {
          action: 'create',
          objectType: 'quote',
          objectId: nextId,
          after: {
            number: existing.number,
            version: existing.version + 1,
            supersedes: existing.id,
            total: totals.totalAmount,
          },
        });

        return { quoteId: nextId, version: existing.version + 1, newVersion: true, totals };
      }

      // Draft, approved or rejected: edited in place, and always back to draft.
      // An approval was for the numbers it saw.
      await tx.client.query(`DELETE FROM quote_line WHERE quote_id = $1`, [existing.id]);
      const totals = await this.applyTotals(tx, existing.id, {
        currency: patch.currency ?? existing.currency,
        tax,
        fields: merged,
        lines,
        status: 'draft',
      });

      await this.audit.writeDiff(tx, {
        objectType: 'quote',
        objectId: existing.id,
        before: { status: existing.status, total: existing.total_amount },
        after: { status: 'draft', total: String(totals.totalAmount) },
      });

      return { quoteId: existing.id, version: existing.version, newVersion: false, totals };
    });
  }

  // -------------------------------------------------------------------------
  // Sending and approval (FR-07.4)
  // -------------------------------------------------------------------------

  /**
   * Sends a quote — or, when a rule trips, submits it for approval instead.
   */
  async send(
    principal: SecurityPrincipal,
    quoteId: string,
  ): Promise<{ status: string; triggers: ApprovalTrigger[] }> {
    this.access.requirePermission(principal, 'quote.write');
    const existing = await this.requireVisible(principal, quoteId, 'quote.write');
    const deal = await this.opportunities.get(principal, existing.opportunity_id);

    return this.db.transaction('quote.send', async (tx) => {
      const locked = await this.lock(tx, quoteId);

      if (locked.status === 'pending_approval') {
        throw new ConflictError('This quote is awaiting approval and cannot be sent yet.');
      }
      if (locked.status === 'rejected') {
        throw new ConflictError('This quote was rejected. Edit it to resubmit.');
      }
      if (locked.status !== 'draft' && locked.status !== 'approved') {
        throw new ConflictError(`A ${locked.status} quote cannot be sent.`);
      }

      if (locked.status === 'draft') {
        const triggers = await this.evaluateApproval(tx, locked, deal.businessLine);

        if (triggers.length > 0) {
          await tx.client.query(
            `UPDATE quote SET status = 'pending_approval', updated_at = now(), updated_by = $2
              WHERE id = $1`,
            [quoteId, principal.userId],
          );
          await tx.client.query(
            `INSERT INTO quote_approval (id, tenant_id, quote_id, rule_id, requested_by, reason)
             VALUES ($1, $2, $3, $4, $5, $6)`,
            [
              newId(),
              tx.context.tenantId,
              quoteId,
              triggers[0]!.ruleId,
              principal.userId,
              JSON.stringify({ triggers }),
            ],
          );

          await this.audit.write(tx, {
            action: 'update',
            objectType: 'quote',
            objectId: quoteId,
            before: { status: 'draft' },
            after: { status: 'pending_approval', triggers },
          });

          // `notification` cannot read identity tables, so the approvers travel on
          // the event — every active user whose role may approve, minus the
          // requester, who by FR-07.4 cannot decide their own quote.
          const approverIds = await this.approversFor(principal.userId, triggers);

          await publish(tx, {
            type: DomainEventType.QuoteSubmittedForApproval,
            aggregateType: 'quote',
            aggregateId: quoteId as Uuid,
            payload: {
              quoteId,
              opportunityId: locked.opportunity_id,
              number: locked.number,
              version: locked.version,
              requesterId: principal.userId,
              ownerId: locked.owner_id,
              triggers,
              approverIds,
            },
          });

          return { status: 'pending_approval', triggers };
        }
      }

      await this.markSent(tx, locked, principal.userId);
      return { status: 'sent', triggers: [] };
    });
  }

  async decide(
    principal: SecurityPrincipal,
    quoteId: string,
    decision: { decision: 'approve' | 'reject'; comment?: string | null | undefined },
  ): Promise<{ status: string }> {
    this.access.requirePermission(principal, 'quote.approve');

    return this.db.transaction('quote.decide', async (tx) => {
      const locked = await this.lock(tx, quoteId);
      if (locked.status !== 'pending_approval') {
        throw new ConflictError(`This quote is ${locked.status}, not awaiting approval.`);
      }

      const pending = await tx.client.query<{ id: string; requested_by: string }>(
        `SELECT id, requested_by FROM quote_approval
          WHERE quote_id = $1 AND status = 'pending'
          ORDER BY created_at DESC LIMIT 1
          FOR UPDATE`,
        [quoteId],
      );
      const approval = pending.rows[0];
      if (!approval) throw new NotFoundError('Pending approval', quoteId);

      // FR-07.4 puts a second person between a rep and a discount.
      if (approval.requested_by === principal.userId) {
        throw new ForbiddenError('You cannot decide on an approval you requested.');
      }

      const status = decision.decision === 'approve' ? 'approved' : 'rejected';

      await tx.client.query(
        `UPDATE quote_approval
            SET status = $2, decided_by = $3, decided_at = now(), comment = $4
          WHERE id = $1`,
        [approval.id, status, principal.userId, decision.comment ?? null],
      );
      await tx.client.query(
        `UPDATE quote SET status = $2, updated_at = now(), updated_by = $3 WHERE id = $1`,
        [quoteId, status, principal.userId],
      );

      await this.audit.write(tx, {
        action: 'update',
        objectType: 'quote',
        objectId: quoteId,
        before: { status: 'pending_approval' },
        after: { status, approverId: principal.userId, comment: decision.comment ?? null },
      });

      await publish(tx, {
        type:
          status === 'approved'
            ? DomainEventType.QuoteApproved
            : DomainEventType.QuoteRejected,
        aggregateType: 'quote',
        aggregateId: quoteId as Uuid,
        payload: {
          quoteId,
          opportunityId: locked.opportunity_id,
          number: locked.number,
          version: locked.version,
          requesterId: approval.requested_by,
          approverId: principal.userId,
          ownerId: locked.owner_id,
          comment: decision.comment ?? null,
        },
      });

      return { status };
    });
  }

  // -------------------------------------------------------------------------
  // Reads
  // -------------------------------------------------------------------------

  async get(principal: SecurityPrincipal, quoteId: string) {
    const quote = await this.requireVisible(principal, quoteId, 'quote.read');
    const [lines, approvals] = await Promise.all([
      this.linesOf(quoteId),
      this.approvalsOf(quoteId),
    ]);
    return { ...this.present(quote), lines, approvals };
  }

  /**
   * The quotes this user may see, newest first (FR-07.1).
   *
   * Raw SQL like the rest of this module, and keyset paged on
   * `(created_at, id)` so a page boundary cannot repeat or skip a row. The
   * scope narrows the rows rather than filtering them afterwards: a rep sees
   * their own, a manager sees everything (TAD 2.5). A quote carries no team
   * column, so team scope resolves to own — showing too little, not too much.
   */
  async list(
    principal: SecurityPrincipal,
    options: { status?: string | undefined; limit?: number | undefined; cursor?: string | undefined } = {},
  ) {
    const scope = this.access.requirePermission(principal, 'quote.read');
    const limit = Math.min(Math.max(options.limit ?? 50, 1), 200);

    const where: string[] = ['q.deleted_at IS NULL'];
    const params: unknown[] = [];

    if (scope !== 'all') {
      params.push(principal.userId);
      where.push(`q.owner_id = $${params.length}`);
    }
    if (options.status) {
      params.push(options.status);
      where.push(`q.status = $${params.length}`);
    }
    if (options.cursor) {
      const [createdAt, id] = options.cursor.split('|');
      params.push(createdAt, id);
      where.push(`(q.created_at, q.id) < ($${params.length - 1}::timestamptz, $${params.length}::uuid)`);
    }
    params.push(limit + 1);

    const result = await this.db.read('quote.list', async ({ client }) =>
      client.query<QuoteRow>(
        `SELECT ${QUOTE_COLUMNS} FROM quote q
          WHERE ${where.join(' AND ')}
          ORDER BY q.created_at DESC, q.id DESC
          LIMIT $${params.length}`,
        params,
      ),
    );

    const page = result.rows.slice(0, limit);
    const last = page.at(-1);
    return {
      items: page.map((row) => this.present(row)),
      nextCursor: result.rows.length > limit && last ? `${new Date(last.created_at).toISOString()}|${last.id}` : null,
    };
  }

  /** Every quote and version on a deal, newest first. */
  async forOpportunity(principal: SecurityPrincipal, opportunityId: string) {
    this.access.requirePermission(principal, 'quote.read');
    await this.opportunities.get(principal, opportunityId);

    const result = await this.db.read('quote.forOpportunity', async ({ client }) =>
      client.query<QuoteRow>(
        `SELECT ${QUOTE_COLUMNS} FROM quote
          WHERE opportunity_id = $1 AND deleted_at IS NULL
          ORDER BY number DESC, version DESC`,
        [opportunityId],
      ),
    );
    return result.rows.map((row) => this.present(row));
  }

  async pendingApprovals(principal: SecurityPrincipal) {
    this.access.requirePermission(principal, 'quote.approve');

    const result = await this.db.read('quote.pendingApprovals', async ({ client }) =>
      client.query<{
        approval_id: string;
        quote_id: string;
        number: string;
        version: number;
        total_amount: string;
        currency: string;
        requested_by: string;
        reason: Record<string, unknown>;
        created_at: Date;
      }>(
        `SELECT a.id AS approval_id, q.id AS quote_id, q.number, q.version,
                q.total_amount::text, q.currency, a.requested_by, a.reason, a.created_at
           FROM quote_approval a
           JOIN quote q ON q.id = a.quote_id
          WHERE a.status = 'pending' AND q.deleted_at IS NULL
          ORDER BY a.created_at`,
      ),
    );

    return result.rows.map((row) => ({
      approvalId: row.approval_id,
      quoteId: row.quote_id,
      number: row.number,
      version: row.version,
      totalAmount: Number(row.total_amount),
      currency: row.currency,
      requestedBy: row.requested_by,
      reason: row.reason,
      requestedAt: row.created_at,
    }));
  }

  async pdfUrl(principal: SecurityPrincipal, quoteId: string) {
    const quote = await this.requireVisible(principal, quoteId, 'quote.read');
    if (!quote.pdf_attachment_id) {
      throw new NotFoundError('Quote PDF', `${quote.number} v${quote.version}`);
    }
    return this.attachments.downloadUrl(principal, quote.pdf_attachment_id);
  }

  // -------------------------------------------------------------------------
  // Rendering (FR-07.3, ADR-10)
  // -------------------------------------------------------------------------

  /**
   * Renders a quote's PDF and stores it. Called by the `QuoteSent` consumer.
   *
   * Idempotent: a version that already has its PDF is not rendered again. The
   * version is in the filename, so the object a customer downloaded is always
   * identifiable as the one they were sent.
   */
  async renderPdf(quoteId: string): Promise<{ attachmentId: string; rendered: boolean }> {
    const quote = await this.loadRow(quoteId);
    if (!quote) throw new NotFoundError('Quote', quoteId);
    if (quote.pdf_attachment_id) {
      return { attachmentId: quote.pdf_attachment_id, rendered: false };
    }

    const html = renderQuoteHtml(await this.document(quote));
    const pdf = await this.renderer.render(html);

    const stored = await this.attachments.storeGenerated({
      tenantId: requireTenantContext('quote.renderPdf').tenantId,
      filename: `${quote.number}-v${quote.version}.pdf`,
      contentType: 'application/pdf',
      body: pdf,
      uploadedBy: quote.owner_id,
      relatedType: 'opportunity',
      relatedId: quote.opportunity_id,
    });

    await this.db.transaction('quote.attachPdf', async (tx) => {
      await tx.client.query(
        `UPDATE quote SET pdf_attachment_id = $2 WHERE id = $1 AND pdf_attachment_id IS NULL`,
        [quoteId, stored.attachmentId],
      );
    });

    return { attachmentId: stored.attachmentId, rendered: true };
  }

  /** The first page as a PNG, for a preview. No storage. */
  async previewPng(principal: SecurityPrincipal, quoteId: string): Promise<Uint8Array> {
    const quote = await this.requireVisible(principal, quoteId, 'quote.read');
    return this.renderer.screenshotFirstPage(renderQuoteHtml(await this.document(quote)));
  }

  /** The HTML a quote renders to — for the proposal renderer and for tests. */
  async html(quoteId: string): Promise<string> {
    const quote = await this.loadRow(quoteId);
    if (!quote) throw new NotFoundError('Quote', quoteId);
    return renderQuoteHtml(await this.document(quote));
  }

  // -------------------------------------------------------------------------
  // Internals
  // -------------------------------------------------------------------------

  private async resolveLines(
    lines: readonly QuoteLineInput[],
    currency: string,
  ): Promise<ResolvedLine[]> {
    const resolved: ResolvedLine[] = [];

    for (const line of lines) {
      if (!line.productId) {
        resolved.push({
          productId: null,
          priceId: null,
          description: line.description ?? '',
          unit: null,
          quantity: line.quantity,
          unitRate: line.unitRate ?? 0,
          discountPct: line.discountPct ?? 0,
          taxable: line.taxable ?? true,
        });
        continue;
      }

      const price = await this.priceBook.resolveLine(line.productId, currency, line.quantity);
      const computed = price.unitRate * line.quantity;

      // A plan below its floor is quoted as the floor, on one line, with the
      // headcount in the description — exact, where spreading the minimum over
      // the headcount would produce a rate with a fractional paisa.
      if (price.kind === 'plan' && price.minAmount !== null && computed < price.minAmount) {
        resolved.push({
          productId: price.productId,
          priceId: price.priceId,
          description: `${price.name} — minimum monthly charge (${line.quantity} employees)`,
          unit: price.unit,
          quantity: 1,
          unitRate: price.minAmount,
          discountPct: line.discountPct ?? 0,
          taxable: price.taxable,
        });
        continue;
      }

      resolved.push({
        productId: price.productId,
        priceId: price.priceId,
        description:
          line.description ??
          (price.tierApplied ? `${price.name} (volume rate)` : price.name),
        unit: price.unit,
        quantity: line.quantity,
        unitRate: price.unitRate,
        discountPct: line.discountPct ?? 0,
        taxable: price.taxable,
      });
    }

    return resolved;
  }

  private async writeQuote(
    tx: TenantTransaction,
    input: {
      id: string;
      opportunityId: string;
      accountId: string;
      ownerId: string;
      number: string;
      version: number;
      supersedesId: string | null;
      currency: string;
      tax: TaxRule | null;
      fields: QuoteDraftInput;
      lines: ResolvedLine[];
    },
  ): Promise<QuoteTotals> {
    await tx.client.query(
      `INSERT INTO quote
         (id, tenant_id, opportunity_id, account_id, owner_id, number, version,
          supersedes_id, status, currency, created_by, updated_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 'draft', $9, $10, $10)`,
      [
        input.id,
        tx.context.tenantId,
        input.opportunityId,
        input.accountId,
        input.ownerId,
        input.number,
        input.version,
        input.supersedesId,
        input.currency,
        tx.context.userId,
      ],
    );

    return this.applyTotals(tx, input.id, {
      currency: input.currency,
      tax: input.tax,
      fields: input.fields,
      lines: input.lines,
      status: 'draft',
    });
  }

  /** Writes the lines and every computed total onto an existing quote row. */
  private async applyTotals(
    tx: TenantTransaction,
    quoteId: string,
    input: {
      currency: string;
      tax: TaxRule | null;
      fields: QuoteDraftInput;
      lines: ResolvedLine[];
      status: string;
    },
  ): Promise<QuoteTotals> {
    const discountPct = input.fields.discountPct ?? 0;
    const taxInclusive = input.fields.taxInclusive ?? false;

    const totals = computeTotals(
      input.lines.map((line) => ({
        quantity: line.quantity,
        unitRate: line.unitRate,
        discountPct: line.discountPct,
        taxable: line.taxable,
      })),
      discountPct,
      input.tax,
      taxInclusive,
    );

    const { rate, rateDate } = await this.opportunities.rateFor(tx, input.currency);

    for (const [index, line] of input.lines.entries()) {
      await tx.client.query(
        `INSERT INTO quote_line
           (id, tenant_id, quote_id, product_id, price_id, description, unit,
            quantity, unit_rate, discount_pct, line_total, taxable, position)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)`,
        [
          newId(),
          tx.context.tenantId,
          quoteId,
          line.productId,
          line.priceId,
          line.description,
          line.unit,
          line.quantity,
          line.unitRate,
          line.discountPct,
          totals.lines[index]!.lineTotal,
          line.taxable,
          index,
        ],
      );
    }

    await tx.client.query(
      `UPDATE quote
          SET status = $2, currency = $3, fx_rate = $4, fx_rate_date = $5,
              subtotal = $6, discount_pct = $7, discount_amount = $8,
              net_amount = $9, tax_rule_id = $10, tax_amount = $11,
              total_amount = $12, total_amount_base = $13, tax_inclusive = $14,
              contact_id = $15, valid_until = $16, payment_terms = $17,
              milestones = $18, notes = $19, terms = $20,
              updated_at = now(), updated_by = $21
        WHERE id = $1`,
      [
        quoteId,
        input.status,
        input.currency,
        rate,
        rateDate,
        totals.subtotal,
        discountPct,
        totals.discountAmount,
        totals.netAmount,
        input.tax?.id ?? null,
        totals.taxAmount,
        totals.totalAmount,
        // Snapshotted with the rate, exactly as an opportunity's amount_base is.
        (totals.totalAmount * rate).toFixed(2),
        taxInclusive,
        input.fields.contactId ?? null,
        input.fields.validUntil ?? null,
        input.fields.paymentTerms ?? null,
        JSON.stringify(input.fields.milestones ?? []),
        input.fields.notes ?? null,
        input.fields.terms ?? null,
        tx.context.userId,
      ],
    );

    return totals;
  }

  private async markSent(
    tx: TenantTransaction,
    quote: QuoteRow,
    userId: string,
  ): Promise<void> {
    const sentAt = new Date();

    await tx.client.query(
      `UPDATE quote SET status = 'sent', sent_at = $2, updated_at = now(), updated_by = $3
        WHERE id = $1`,
      [quote.id, sentAt, userId],
    );

    // The previously sent version of the same quote is now superseded.
    await tx.client.query(
      `UPDATE quote SET status = 'superseded', updated_at = now()
        WHERE number = $1 AND id <> $2 AND status = 'sent'`,
      [quote.number, quote.id],
    );

    await this.audit.write(tx, {
      action: 'update',
      objectType: 'quote',
      objectId: quote.id,
      before: { status: quote.status },
      after: { status: 'sent', sentAt: sentAt.toISOString() },
    });

    await publish(tx, {
      type: DomainEventType.QuoteSent,
      aggregateType: 'quote',
      aggregateId: quote.id as Uuid,
      payload: {
        quoteId: quote.id,
        opportunityId: quote.opportunity_id,
        accountId: quote.account_id,
        ownerId: quote.owner_id,
        number: quote.number,
        version: quote.version,
        currency: quote.currency,
        fxRate: Number(quote.fx_rate),
        totalAmount: Number(quote.total_amount),
        totalAmountBase: Number(quote.total_amount_base),
        sentAt: sentAt.toISOString(),
      },
    });
  }

  private async evaluateApproval(
    tx: TenantTransaction,
    quote: QuoteRow,
    businessLine: string,
  ): Promise<ApprovalTrigger[]> {
    const [rules, lines] = await Promise.all([
      tx.client.query<{
        id: string;
        name: string;
        business_line: string | null;
        max_discount_pct: string | null;
        amount_base_threshold: string | null;
      }>(
        `SELECT id, name, business_line::text, max_discount_pct::text,
                amount_base_threshold::text
           FROM approval_rule WHERE active = true ORDER BY position`,
      ),
      tx.client.query<{ discount_pct: string }>(
        `SELECT discount_pct::text FROM quote_line WHERE quote_id = $1`,
        [quote.id],
      ),
    ]);

    return approvalTriggers(
      {
        businessLine,
        effectiveDiscountPct: effectiveDiscountPct(
          Number(quote.discount_pct),
          lines.rows.map((row) => ({ discountPct: Number(row.discount_pct) })),
        ),
        totalAmountBase: Number(quote.total_amount_base),
      },
      rules.rows.map((row) => ({
        id: row.id,
        name: row.name,
        businessLine: row.business_line,
        maxDiscountPct: row.max_discount_pct === null ? null : Number(row.max_discount_pct),
        amountBaseThreshold:
          row.amount_base_threshold === null ? null : Number(row.amount_base_threshold),
      })),
    );
  }

  /** Active users in a role that may approve these triggers, never the requester. */
  private async approversFor(
    requesterId: string,
    triggers: readonly ApprovalTrigger[],
  ): Promise<string[]> {
    const roleKeys = new Set(['super_admin']);
    const rules = await this.db.read('quote.approverRoles', async ({ client }) =>
      client.query<{ approver_role_key: string }>(
        `SELECT approver_role_key FROM approval_rule WHERE id = ANY($1::uuid[])`,
        [triggers.map((t) => t.ruleId)],
      ),
    );
    for (const row of rules.rows) roleKeys.add(row.approver_role_key);

    const users = await this.users.list();
    return users
      .filter((u) => u.status === 'active' && roleKeys.has(u.roleKey) && u.id !== requesterId)
      .map((u) => u.id);
  }

  /**
   * `QUO-2026-0001`, sequential per tenant per year.
   *
   * A transaction-scoped advisory lock rather than `max()+1` alone: two quotes
   * created at once would otherwise both read the same maximum and collide on
   * `uq_quote_number_version`. The lock is released at commit.
   */
  private async nextNumber(tx: TenantTransaction): Promise<string> {
    const year = new Date().getUTCFullYear();
    await tx.client.query(`SELECT pg_advisory_xact_lock(hashtext($1))`, [
      `quote-number:${tx.context.tenantId}:${year}`,
    ]);

    const result = await tx.client.query<{ next: string }>(
      `SELECT (coalesce(max(substring(number FROM 10)::int), 0) + 1)::text AS next
         FROM quote WHERE number LIKE $1`,
      [`QUO-${year}-%`],
    );

    return `QUO-${year}-${String(result.rows[0]?.next ?? '1').padStart(4, '0')}`;
  }

  private async document(quote: QuoteRow): Promise<QuoteDocument> {
    const [lines, account, owner, deal, contacts] = await Promise.all([
      this.linesOf(quote.id),
      this.accounts.byId(quote.account_id),
      this.users.byId(quote.owner_id),
      this.opportunities.byId(quote.opportunity_id),
      this.contacts.forAccount(quote.account_id),
    ]);

    const tax = quote.tax_rule_id ? await this.priceBook.taxRuleById(quote.tax_rule_id) : null;
    const totals = computeTotals(
      lines.map((line) => ({
        quantity: line.quantity,
        unitRate: line.unitRate,
        discountPct: line.discountPct,
        taxable: line.taxable,
      })),
      Number(quote.discount_pct),
      tax,
      quote.tax_inclusive,
    );

    const branding = await this.configuration.brandingFor(deal?.businessLine ?? null);
    const contact = contacts.find((candidate) => candidate.id === quote.contact_id);

    return {
      number: quote.number,
      version: quote.version,
      status: quote.status,
      issuedOn: (quote.sent_at ?? quote.created_at).toISOString().slice(0, 10),
      validUntil: quote.valid_until,
      currency: quote.currency,
      taxInclusive: quote.tax_inclusive,
      paymentTerms: quote.payment_terms,
      notes: quote.notes,
      terms: quote.terms,
      milestones: quote.milestones ?? [],
      account: { name: account?.name ?? 'Customer', country: account?.hqCountry ?? null },
      contact: contact
        ? { name: contact.name, email: contact.emails[0] ?? null }
        : null,
      owner: { name: owner.fullName, email: owner.email },
      lines,
      subtotal: totals.subtotal,
      discountPct: Number(quote.discount_pct),
      discountAmount: totals.discountAmount,
      netAmount: totals.netAmount,
      taxBreakdown: totals.taxBreakdown,
      totalAmount: totals.totalAmount,
      branding: {
        displayName: branding?.displayName ?? 'Medro',
        legalName: branding?.legalName ?? 'Medro IT Services',
        address: branding?.address ?? null,
        taxId: branding?.taxId ?? null,
        email: branding?.email ?? null,
        website: branding?.website ?? null,
        logoDataUri: branding?.logoDataUri ?? null,
        primaryColour: branding?.primaryColour ?? '#1F3A5F',
        accentColour: branding?.accentColour ?? '#E07A2F',
        footerNote: branding?.footerNote ?? null,
      },
    };
  }

  private async linesOf(quoteId: string): Promise<Array<ResolvedLine & { lineTotal: number }>> {
    const result = await this.db.read('quote.lines', async ({ client }) =>
      client.query<{
        product_id: string | null;
        price_id: string | null;
        description: string;
        unit: string | null;
        quantity: string;
        unit_rate: string;
        discount_pct: string;
        line_total: string;
        taxable: boolean;
      }>(
        `SELECT product_id, price_id, description, unit, quantity::text,
                unit_rate::text, discount_pct::text, line_total::text, taxable
           FROM quote_line WHERE quote_id = $1 ORDER BY position`,
        [quoteId],
      ),
    );

    return result.rows.map((row) => ({
      productId: row.product_id,
      priceId: row.price_id,
      description: row.description,
      unit: row.unit,
      quantity: Number(row.quantity),
      unitRate: Number(row.unit_rate),
      discountPct: Number(row.discount_pct),
      lineTotal: Number(row.line_total),
      taxable: row.taxable,
    }));
  }

  private async approvalsOf(quoteId: string) {
    const result = await this.db.read('quote.approvals', async ({ client }) =>
      client.query<{
        id: string;
        status: string;
        requested_by: string;
        decided_by: string | null;
        decided_at: Date | null;
        comment: string | null;
        reason: Record<string, unknown>;
        created_at: Date;
      }>(
        `SELECT id, status, requested_by, decided_by, decided_at, comment, reason, created_at
           FROM quote_approval WHERE quote_id = $1 ORDER BY created_at DESC`,
        [quoteId],
      ),
    );

    return result.rows.map((row) => ({
      id: row.id,
      status: row.status,
      requestedBy: row.requested_by,
      decidedBy: row.decided_by,
      decidedAt: row.decided_at,
      comment: row.comment,
      reason: row.reason,
      requestedAt: row.created_at,
    }));
  }

  private async loadRow(quoteId: string): Promise<QuoteRow | null> {
    const result = await this.db.read('quote.row', async ({ client }) =>
      client.query<QuoteRow>(
        `SELECT ${QUOTE_COLUMNS} FROM quote WHERE id = $1 AND deleted_at IS NULL`,
        [quoteId],
      ),
    );
    return result.rows[0] ?? null;
  }

  private async lock(tx: TenantTransaction, quoteId: string): Promise<QuoteRow> {
    const result = await tx.client.query<QuoteRow>(
      `SELECT ${QUOTE_COLUMNS} FROM quote WHERE id = $1 AND deleted_at IS NULL FOR UPDATE`,
      [quoteId],
    );
    const row = result.rows[0];
    if (!row) throw new NotFoundError('Quote', quoteId);
    return row;
  }

  /**
   * A quote is visible exactly when its deal is. Delegating to the deal's ACL
   * means a quote can never be seen by someone who cannot see what it is for.
   */
  private async requireVisible(
    principal: SecurityPrincipal,
    quoteId: string,
    permission: string,
  ): Promise<QuoteRow> {
    this.access.requirePermission(principal, permission);
    const quote = await this.loadRow(quoteId);
    if (!quote) throw new NotFoundError('Quote', quoteId);

    const deal = await this.opportunities.get(principal, quote.opportunity_id);
    this.access.assertRecordVisible(principal, permission, {
      ownerId: deal.ownerId,
      ownerTeamId: deal.ownerTeamId,
    });
    return quote;
  }

  private present(row: QuoteRow) {
    return {
      id: row.id,
      opportunityId: row.opportunity_id,
      accountId: row.account_id,
      contactId: row.contact_id,
      ownerId: row.owner_id,
      number: row.number,
      version: row.version,
      status: row.status,
      currency: row.currency,
      taxInclusive: row.tax_inclusive,
      discountPct: Number(row.discount_pct),
      subtotal: Number(row.subtotal),
      discountAmount: Number(row.discount_amount),
      netAmount: Number(row.net_amount),
      taxAmount: Number(row.tax_amount),
      totalAmount: Number(row.total_amount),
      totalAmountBase: Number(row.total_amount_base),
      validUntil: row.valid_until,
      paymentTerms: row.payment_terms,
      milestones: row.milestones ?? [],
      notes: row.notes,
      terms: row.terms,
      hasPdf: row.pdf_attachment_id !== null,
      sentAt: row.sent_at,
      createdAt: row.created_at,
    };
  }
}
