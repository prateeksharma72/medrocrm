import { Inject, Injectable } from '@nestjs/common';
import { TenantDb } from '../../../../shared-kernel/db/tenant-db.js';
import { NotFoundError } from '../../../../shared-kernel/errors/problem.js';
import type { SecurityPrincipal } from '../../../../shared-kernel/security/principal.js';
import { requireTenantContext } from '../../../../shared-kernel/tenant/tenant-context.js';
import { AttachmentService } from '../../../activity/index.js';
import { PDF_RENDERER, type PdfRenderer } from '../../dto/pdf.contract.js';
import { escapeHtml, formatMoney } from '../domain/quote-template.js';
import { QuoteService } from './quote.service.js';

/**
 * Proposals and SOWs (FR-07.5) — minimal, and P1.
 *
 * A template is a list of sections with `{{merge.fields}}`; rendering merges
 * them from a quote and prints the result through the same Chromium renderer as
 * the quote itself. There is no editor: FR-07.5's builder is not in the MVP,
 * and the seeded Services SOW is edited as data.
 *
 * Merge values are escaped before substitution. A template is admin-authored
 * but the values are customer and rep text — the notes in particular — and they
 * land in HTML a browser parses.
 */
export interface MergeResult {
  readonly sections: Array<{ heading: string; bodyHtml: string }>;
  /** Placeholders the template used that had no value — shown, not hidden. */
  readonly missing: string[];
}

/** Replaces `{{a.b}}` with escaped values. Unknown fields are reported. */
export function mergeTemplate(
  sections: ReadonlyArray<{ heading: string; body: string }>,
  fields: Readonly<Record<string, string>>,
): MergeResult {
  const missing = new Set<string>();

  const merge = (text: string, escape: boolean) =>
    text.replace(/\{\{\s*([a-zA-Z0-9_.]+)\s*\}\}/g, (_match, key: string) => {
      const value = fields[key];
      if (value === undefined || value === '') {
        missing.add(key);
        return '';
      }
      return escape ? escapeHtml(value) : value;
    });

  return {
    sections: sections.map((section) => ({
      heading: escapeHtml(merge(section.heading, false)),
      bodyHtml: merge(escapeHtml(section.body), true).replace(/\n/g, '<br>'),
    })),
    missing: [...missing],
  };
}

@Injectable()
export class ProposalService {
  constructor(
    private readonly db: TenantDb,
    private readonly quotes: QuoteService,
    private readonly attachments: AttachmentService,
    @Inject(PDF_RENDERER) private readonly renderer: PdfRenderer,
  ) {}

  async renderSow(
    principal: SecurityPrincipal,
    quoteId: string,
    templateKey: string,
  ): Promise<{ attachmentId: string; missingFields: string[] }> {
    const quote = await this.quotes.get(principal, quoteId);

    const template = await this.db.read('proposal.template', async ({ client }) =>
      client.query<{ name: string; sections: Array<{ heading: string; body: string }> }>(
        `SELECT name, sections FROM proposal_template WHERE key = $1 AND active = true`,
        [templateKey],
      ),
    );
    const row = template.rows[0];
    if (!row) throw new NotFoundError('Proposal template', templateKey);

    const accountName = await this.db.read('proposal.account', async ({ client }) =>
      client.query<{ name: string }>(`SELECT name FROM account WHERE id = $1`, [
        quote.accountId,
      ]),
    );

    const merged = mergeTemplate(row.sections, {
      'account.name': accountName.rows[0]?.name ?? '',
      'quote.number': quote.number,
      'quote.date': new Date().toISOString().slice(0, 10),
      'quote.notes': quote.notes ?? '',
      'quote.terms': quote.terms ?? '',
      'quote.currency': quote.currency,
      'quote.total': formatMoney(quote.totalAmount, quote.currency),
      'quote.validUntil': quote.validUntil ?? '',
      'quote.milestones': quote.milestones
        .map((m) => `${m.name}: ${m.percent}%`)
        .join('\n'),
    });

    const html = `<!doctype html><html><head><meta charset="utf-8">
<style>
  body { font-family: "Segoe UI", Arial, sans-serif; color: #1d2330; font-size: 11pt; }
  h1 { color: #1F3A5F; border-bottom: 3px solid #1F3A5F; padding-bottom: 8px; }
  h2 { color: #1F3A5F; font-size: 12pt; margin-top: 22px; }
  p { line-height: 1.55; }
</style></head><body>
<h1>${escapeHtml(row.name)} — ${escapeHtml(quote.number)} v${escapeHtml(quote.version)}</h1>
${merged.sections.map((s) => `<h2>${s.heading}</h2><p>${s.bodyHtml}</p>`).join('')}
</body></html>`;

    const pdf = await this.renderer.render(html);
    const stored = await this.attachments.storeGenerated({
      tenantId: requireTenantContext('proposal.renderSow').tenantId,
      filename: `${quote.number}-v${quote.version}-SOW.pdf`,
      contentType: 'application/pdf',
      body: pdf,
      uploadedBy: principal.userId,
      relatedType: 'opportunity',
      relatedId: quote.opportunityId,
    });

    return { attachmentId: stored.attachmentId, missingFields: merged.missing };
  }
}
