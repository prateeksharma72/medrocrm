/**
 * The quote HTML template (FR-07.3, ADR-10).
 *
 * A pure function from data to HTML, so the layout is testable without a
 * browser and the renderer stays ignorant of quotes.
 *
 * **Every interpolated value is escaped.** Notes, terms, line descriptions and
 * the customer's own name are user-controlled text going into a document a
 * browser parses. An unescaped `<script>` in a note would execute inside the
 * renderer — offline, but still executing — and an unescaped `<img>` would try
 * to fetch. Colours come from the branding table, where a CHECK constrains them
 * to `#rrggbb`, and are re-validated here anyway.
 */
export interface QuoteDocument {
  readonly number: string;
  readonly version: number;
  readonly status: string;
  readonly issuedOn: string;
  readonly validUntil: string | null;
  readonly currency: string;
  readonly taxInclusive: boolean;
  readonly paymentTerms: string | null;
  readonly notes: string | null;
  readonly terms: string | null;
  readonly milestones: ReadonlyArray<{ name: string; percent: number; due?: string | null }>;
  readonly account: { name: string; address?: string | null; country?: string | null };
  readonly contact: { name: string; email?: string | null } | null;
  readonly owner: { name: string; email?: string | null };
  readonly lines: ReadonlyArray<{
    description: string;
    unit: string | null;
    quantity: number;
    unitRate: number;
    discountPct: number;
    lineTotal: number;
  }>;
  readonly subtotal: number;
  readonly discountPct: number;
  readonly discountAmount: number;
  readonly netAmount: number;
  readonly taxBreakdown: ReadonlyArray<{ name: string; rate: number; amount: number }>;
  readonly totalAmount: number;
  readonly branding: {
    displayName: string;
    legalName: string;
    address: string | null;
    taxId: string | null;
    email: string | null;
    website: string | null;
    logoDataUri: string | null;
    primaryColour: string;
    accentColour: string;
    footerNote: string | null;
  };
}

export function escapeHtml(value: string | number | null | undefined): string {
  if (value === null || value === undefined) return '';
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function colour(value: string, fallback: string): string {
  return /^#[0-9A-Fa-f]{6}$/.test(value) ? value : fallback;
}

/** Only an image data URI may reach `src`; anything else would fetch. */
function logo(value: string | null): string | null {
  return value && /^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/.test(value)
    ? value
    : null;
}

export function formatMoney(amount: number, currency: string): string {
  const locale = currency === 'INR' ? 'en-IN' : currency === 'AED' ? 'en-AE' : 'en-US';
  return new Intl.NumberFormat(locale, {
    style: 'currency',
    currency,
    minimumFractionDigits: 2,
  }).format(amount);
}

/** Paragraphs from plain text, escaped, with line breaks kept. */
function paragraphs(text: string | null): string {
  if (!text) return '';
  return text
    .split(/\n{2,}/)
    .map((block) => `<p>${escapeHtml(block).replace(/\n/g, '<br>')}</p>`)
    .join('');
}

export function renderQuoteHtml(doc: QuoteDocument): string {
  const primary = colour(doc.branding.primaryColour, '#1F3A5F');
  const accent = colour(doc.branding.accentColour, '#E07A2F');
  const money = (amount: number) => escapeHtml(formatMoney(amount, doc.currency));
  const logoUri = logo(doc.branding.logoDataUri);

  const rows = doc.lines
    .map(
      (line, index) => `
      <tr>
        <td class="num">${index + 1}</td>
        <td>${escapeHtml(line.description)}</td>
        <td class="num">${escapeHtml(line.quantity)}${line.unit ? ` <span class="muted">${escapeHtml(line.unit)}</span>` : ''}</td>
        <td class="num">${money(line.unitRate)}</td>
        <td class="num">${line.discountPct > 0 ? `${escapeHtml(line.discountPct)}%` : '—'}</td>
        <td class="num strong">${money(line.lineTotal)}</td>
      </tr>`,
    )
    .join('');

  const taxRows = doc.taxBreakdown
    .map(
      (row) =>
        `<tr><td>${escapeHtml(row.name)} (${escapeHtml(row.rate)}%)${doc.taxInclusive ? ' <span class="muted">incl.</span>' : ''}</td><td class="num">${money(row.amount)}</td></tr>`,
    )
    .join('');

  const milestones =
    doc.milestones.length > 0
      ? `<section>
          <h3>Payment milestones</h3>
          <table class="plain">
            ${doc.milestones
              .map(
                (m) =>
                  `<tr><td>${escapeHtml(m.name)}</td><td class="num">${escapeHtml(m.percent)}%</td><td class="num">${money((doc.totalAmount * m.percent) / 100)}</td>${m.due ? `<td class="num muted">${escapeHtml(m.due)}</td>` : '<td></td>'}</tr>`,
              )
              .join('')}
          </table>
        </section>`
      : '';

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>${escapeHtml(doc.number)} v${escapeHtml(doc.version)}</title>
<style>
  * { box-sizing: border-box; }
  body { font-family: "Segoe UI", Arial, sans-serif; color: #1d2330; font-size: 10.5pt; margin: 0; }
  header { display: flex; justify-content: space-between; align-items: flex-start;
           border-bottom: 3px solid ${primary}; padding-bottom: 14px; margin-bottom: 18px; }
  .brand { font-size: 20pt; font-weight: 700; color: ${primary}; letter-spacing: -0.3px; }
  .brand img { max-height: 48px; display: block; margin-bottom: 6px; }
  .legal { color: #5b6475; font-size: 8.5pt; line-height: 1.45; }
  .doc { text-align: right; }
  .doc .label { text-transform: uppercase; letter-spacing: 1.5px; font-size: 8.5pt; color: ${accent}; font-weight: 700; }
  .doc .number { font-size: 15pt; font-weight: 700; color: ${primary}; }
  .doc .meta { color: #5b6475; font-size: 9pt; line-height: 1.5; }
  .parties { display: flex; gap: 24px; margin-bottom: 18px; }
  .party { flex: 1; background: #f5f7fa; border-radius: 6px; padding: 10px 12px; }
  .party h4 { margin: 0 0 4px; font-size: 8pt; text-transform: uppercase; letter-spacing: 1px; color: #5b6475; }
  .party .name { font-weight: 600; }
  table.lines { width: 100%; border-collapse: collapse; margin-bottom: 14px; }
  table.lines th { background: ${primary}; color: #fff; font-weight: 600; font-size: 9pt;
                   text-align: left; padding: 7px 8px; }
  table.lines td { padding: 7px 8px; border-bottom: 1px solid #e4e8ee; vertical-align: top; }
  table.lines tr:nth-child(even) td { background: #fafbfc; }
  .num { text-align: right; white-space: nowrap; font-variant-numeric: tabular-nums; }
  .strong { font-weight: 600; }
  .muted { color: #8a93a3; font-size: 8.5pt; }
  .totals { display: flex; justify-content: flex-end; margin-bottom: 18px; }
  .totals table { min-width: 280px; border-collapse: collapse; }
  .totals td { padding: 4px 8px; }
  .totals .grand td { border-top: 2px solid ${primary}; font-size: 12.5pt; font-weight: 700; color: ${primary}; padding-top: 8px; }
  section { margin-bottom: 14px; }
  h3 { font-size: 10pt; color: ${primary}; margin: 0 0 6px; text-transform: uppercase; letter-spacing: 0.8px; }
  table.plain { border-collapse: collapse; }
  table.plain td { padding: 3px 12px 3px 0; }
  p { margin: 0 0 6px; line-height: 1.5; }
  footer { margin-top: 22px; padding-top: 10px; border-top: 1px solid #e4e8ee; color: #8a93a3; font-size: 8.5pt;
           display: flex; justify-content: space-between; }
  .status { display: inline-block; padding: 2px 8px; border-radius: 10px; background: ${accent}; color: #fff;
            font-size: 8pt; text-transform: uppercase; letter-spacing: 0.8px; }
</style>
</head>
<body>
  <header>
    <div>
      <div class="brand">${logoUri ? `<img src="${logoUri}" alt="">` : ''}${escapeHtml(doc.branding.displayName)}</div>
      <div class="legal">
        ${escapeHtml(doc.branding.legalName)}<br>
        ${doc.branding.address ? `${escapeHtml(doc.branding.address)}<br>` : ''}
        ${doc.branding.taxId ? `${escapeHtml(doc.branding.taxId)}<br>` : ''}
        ${[doc.branding.email, doc.branding.website].filter(Boolean).map(escapeHtml).join(' · ')}
      </div>
    </div>
    <div class="doc">
      <div class="label">Quotation</div>
      <div class="number">${escapeHtml(doc.number)}</div>
      <div class="meta">
        Version ${escapeHtml(doc.version)} · <span class="status">${escapeHtml(doc.status.replace('_', ' '))}</span><br>
        Issued ${escapeHtml(doc.issuedOn)}<br>
        ${doc.validUntil ? `Valid until ${escapeHtml(doc.validUntil)}` : ''}
      </div>
    </div>
  </header>

  <div class="parties">
    <div class="party">
      <h4>Prepared for</h4>
      <div class="name">${escapeHtml(doc.account.name)}</div>
      ${doc.contact ? `<div>${escapeHtml(doc.contact.name)}${doc.contact.email ? ` · ${escapeHtml(doc.contact.email)}` : ''}</div>` : ''}
      ${doc.account.address ? `<div class="muted">${escapeHtml(doc.account.address)}</div>` : ''}
    </div>
    <div class="party">
      <h4>Prepared by</h4>
      <div class="name">${escapeHtml(doc.owner.name)}</div>
      ${doc.owner.email ? `<div>${escapeHtml(doc.owner.email)}</div>` : ''}
      ${doc.paymentTerms ? `<div class="muted">Payment terms: ${escapeHtml(doc.paymentTerms)}</div>` : ''}
    </div>
  </div>

  <table class="lines">
    <thead>
      <tr>
        <th class="num">#</th><th>Description</th><th class="num">Qty</th>
        <th class="num">Rate</th><th class="num">Disc.</th><th class="num">Amount</th>
      </tr>
    </thead>
    <tbody>${rows}</tbody>
  </table>

  <div class="totals">
    <table>
      <tr><td>Subtotal</td><td class="num">${money(doc.subtotal)}</td></tr>
      ${doc.discountAmount > 0 ? `<tr><td>Discount (${escapeHtml(doc.discountPct)}%)</td><td class="num">−${money(doc.discountAmount)}</td></tr>` : ''}
      <tr><td>Net</td><td class="num">${money(doc.netAmount)}</td></tr>
      ${taxRows}
      <tr class="grand"><td>Total ${escapeHtml(doc.currency)}</td><td class="num">${money(doc.totalAmount)}</td></tr>
    </table>
  </div>

  ${milestones}
  ${doc.notes ? `<section><h3>Notes</h3>${paragraphs(doc.notes)}</section>` : ''}
  ${doc.terms ? `<section><h3>Terms &amp; conditions</h3>${paragraphs(doc.terms)}</section>` : ''}

  <footer>
    <span>${escapeHtml(doc.branding.footerNote ?? '')}</span>
    <span>${escapeHtml(doc.number)} · v${escapeHtml(doc.version)}</span>
  </footer>
</body>
</html>`;
}
