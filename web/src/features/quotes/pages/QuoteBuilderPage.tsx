import {
  Badge,
  Breadcrumb,
  Button,
  Card,
  CardHeader,
  Combobox,
  DatePicker,
  FormField,
  Input,
  Select,
  Skeleton,
  Textarea,
  cn,
} from '@medro/design-system';
import { useQuery, useSuspenseQuery } from '@tanstack/react-query';
import { getRouteApi } from '@tanstack/react-router';
import { AlertTriangle, Download, Plus, Send, Stamp, Trash2 } from 'lucide-react';
import { useEffect, useState } from 'react';
import { describeError } from '../../../shared/api/client';
import { useCan } from '../../../shared/auth/me';
import { useT } from '../../../shared/i18n/useT';
import { dealQuery, money } from '../../deals/api';
import {
  QUOTE_CURRENCIES,
  approvalReasonText,
  previewTotals,
  priceBookQuery,
  quotePdfUrl,
  quoteQuery,
  quotesForDealQuery,
  type QuoteCurrency,
  type QuoteDetail,
} from '../api';
import { useSendQuote, useUpdateQuote, type QuoteLineInput } from '../mutations';
import { DecisionDialog, QUOTE_STATUS_LABEL, QUOTE_STATUS_TONE } from './QuotesPage';

const route = getRouteApi('/app/quotes/$quoteId');

interface DraftLine {
  productId: string | null;
  description: string;
  quantity: string;
  unitRate: string;
  discountPct: string;
}

const emptyLine = (): DraftLine => ({ productId: null, description: '', quantity: '1', unitRate: '', discountPct: '0' });

function linesOf(quote: QuoteDetail | undefined): DraftLine[] {
  if (!quote || quote.lines.length === 0) return [emptyLine()];
  return quote.lines.map((line) => ({
    productId: line.productId,
    description: line.description,
    quantity: String(Number(line.quantity)),
    unitRate: String(Number(line.unitRate)),
    discountPct: String(Number(line.discountPct)),
  }));
}

/**
 * FR-07.1–FR-07.4: the quote builder.
 *
 * A quote that has left draft is read-only here: editing a sent or approved
 * version in place would rewrite what the customer was shown. The version
 * history beside it is how you get back to any of them.
 */
export function QuoteBuilderPage() {
  const t = useT();
  const can = useCan();
  const { quoteId } = route.useParams();
  const navigate = route.useNavigate();
  const { data: quote } = useSuspenseQuery(quoteQuery(quoteId));
  const deal = useQuery(dealQuery(quote.opportunityId));
  const versions = useQuery(quotesForDealQuery(quote.opportunityId));
  const priceBook = useQuery(priceBookQuery());
  const update = useUpdateQuote(quote.opportunityId);
  const send = useSendQuote(quote.opportunityId);

  const editable = can('quote.write') && quote.status === 'draft';
  const [lines, setLines] = useState<DraftLine[]>(() => linesOf(quote));
  const [currency, setCurrency] = useState<QuoteCurrency>(quote.currency);
  const [discountPct, setDiscountPct] = useState(String(quote.discountPct ?? 0));
  const [validUntil, setValidUntil] = useState<string | null>(quote.validUntil);
  const [paymentTerms, setPaymentTerms] = useState(quote.paymentTerms ?? '');
  const [notes, setNotes] = useState(quote.notes ?? '');
  const [terms, setTerms] = useState(quote.terms ?? '');
  const [milestones, setMilestones] = useState(quote.milestones ?? []);
  const [formError, setFormError] = useState<string | null>(null);
  const [deciding, setDeciding] = useState<'approve' | 'reject' | null>(null);

  useEffect(() => {
    setLines(linesOf(quote));
    setCurrency(quote.currency);
    setDiscountPct(String(quote.discountPct ?? 0));
    setValidUntil(quote.validUntil);
    setPaymentTerms(quote.paymentTerms ?? '');
    setNotes(quote.notes ?? '');
    setTerms(quote.terms ?? '');
    setMilestones(quote.milestones ?? []);
  }, [quote]);

  const preview = previewTotals(lines, Number(discountPct) || 0);
  const pendingApproval = quote.approvals.find((approval) => approval.status === 'pending');
  const lastDecision = quote.approvals.find((approval) => approval.status !== 'pending');

  const save = () => {
    setFormError(null);
    const body = {
      currency,
      discountPct: Number(discountPct) || 0,
      validUntil,
      paymentTerms: paymentTerms.trim() || null,
      notes: notes.trim() || null,
      terms: terms.trim() || null,
      ...(milestones.length > 0 ? { milestones } : {}),
      lines: lines
        .filter((line) => line.description.trim() !== '' || line.productId)
        .map<QuoteLineInput>((line) => ({
          ...(line.productId ? { productId: line.productId } : {}),
          ...(line.description.trim() ? { description: line.description.trim() } : {}),
          quantity: Number(line.quantity) || 1,
          ...(line.unitRate.trim() ? { unitRate: Number(line.unitRate) } : {}),
          ...(Number(line.discountPct) ? { discountPct: Number(line.discountPct) } : {}),
        })),
    };
    update.mutate({ id: quote.id, patch: body }, { onError: (error) => setFormError(describeError(error).detail ?? describeError(error).title) });
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <header className="flex flex-col gap-3 border-b border-line bg-surface px-6 py-4">
        <Breadcrumb
          items={[
            { label: t('quotes.title'), onClick: () => void navigate({ to: '/quotes', search: {} }) },
            { label: `${quote.number} v${quote.version}` },
          ]}
        />

        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-3">
            <h1 className="tabular font-mono text-2xl font-semibold text-fg">{quote.number}</h1>
            <Badge tone={QUOTE_STATUS_TONE[quote.status]}>{t(QUOTE_STATUS_LABEL[quote.status])}</Badge>
            {deal.data ? <span className="text-sm text-fg-muted">{deal.data.name}</span> : null}
          </div>

          <div className="flex items-center gap-2">
            {quote.hasPdf ? (
              <Button
                leadingIcon={Download}
                onClick={async () => {
                  const pdf = await quotePdfUrl(quote.id);
                  window.open(pdf.url, '_blank', 'noopener');
                }}
              >
                {t('quotes.pdf')}
              </Button>
            ) : null}
            {can('quote.approve') && pendingApproval ? (
              <>
                <Button onClick={() => setDeciding('reject')}>{t('quotes.reject')}</Button>
                <Button variant="primary" leadingIcon={Stamp} onClick={() => setDeciding('approve')}>
                  {t('quotes.approve')}
                </Button>
              </>
            ) : null}
            {can('quote.write') && (quote.status === 'draft' || quote.status === 'approved') ? (
              <Button variant="primary" leadingIcon={Send} loading={send.isPending} onClick={() => send.mutate(quote.id)}>
                {t('quotes.send')}
              </Button>
            ) : null}
          </div>
        </div>

        {pendingApproval ? (
          <p role="status" className="flex items-center gap-2 rounded-md border border-warning-border bg-warning-bg px-3 py-2 text-sm text-warning-fg">
            <Stamp className="size-4 shrink-0" aria-hidden />
            {t('quotes.banner.pending', { reason: approvalReasonText(pendingApproval.reason) || t('quotes.banner.rule') })}
          </p>
        ) : quote.status === 'rejected' && lastDecision ? (
          <p role="status" className="flex items-center gap-2 rounded-md border border-danger-border bg-danger-bg px-3 py-2 text-sm text-danger-fg">
            <AlertTriangle className="size-4 shrink-0" aria-hidden />
            {t('quotes.banner.rejected', { comment: lastDecision.comment ?? '' })}
          </p>
        ) : quote.status === 'approved' ? (
          <p role="status" className="flex items-center gap-2 rounded-md border border-success-border bg-success-bg px-3 py-2 text-sm text-success-fg">
            <Stamp className="size-4 shrink-0" aria-hidden />
            {t('quotes.banner.approved')}
          </p>
        ) : null}
      </header>

      <div className="grid min-h-0 flex-1 grid-cols-1 gap-6 overflow-auto p-6 lg:grid-cols-[minmax(0,1fr)_20rem]">
        <div className="flex min-w-0 flex-col gap-4">
          {formError ? (
            <p role="alert" className="flex items-start gap-2 rounded-md border border-danger-border bg-danger-bg px-3 py-2 text-sm text-danger-fg">
              <AlertTriangle className="mt-0.5 size-4 shrink-0" aria-hidden />
              {formError}
            </p>
          ) : null}

          <Card>
            <CardHeader title={t('quotes.lines')} description={editable ? t('quotes.linesHelp') : t('quotes.readOnly')} />
            <div className="px-4 pb-4">
              <div className="overflow-x-auto">
                <table className="w-full text-sm">
                  <thead>
                    <tr className="text-left text-xs text-fg-muted">
                      <th scope="col" className="py-1.5 pr-3 font-medium">{t('quotes.line.product')}</th>
                      <th scope="col" className="py-1.5 pr-3 font-medium">{t('quotes.line.description')}</th>
                      <th scope="col" className="py-1.5 pr-3 text-right font-medium">{t('quotes.line.qty')}</th>
                      <th scope="col" className="py-1.5 pr-3 text-right font-medium">{t('quotes.line.rate')}</th>
                      <th scope="col" className="py-1.5 pr-3 text-right font-medium">{t('quotes.line.discount')}</th>
                      <th scope="col" className="py-1.5 pr-3 text-right font-medium">{t('quotes.line.total')}</th>
                      <th scope="col" className="w-8" />
                    </tr>
                  </thead>
                  <tbody>
                    {lines.map((line, index) => {
                      const lineTotal = (Number(line.quantity) || 0) * (Number(line.unitRate) || 0) * (1 - (Number(line.discountPct) || 0) / 100);
                      return (
                        <tr key={index} className="border-t border-line align-top">
                          <td className="py-2 pr-3">
                            {editable ? (
                              <Combobox
                                value={line.productId}
                                aria-label={t('quotes.line.product')}
                                options={(priceBook.data ?? []).map((entry) => ({ value: entry.productId ?? entry.id, label: entry.name }))}
                                clearable
                                onChange={(value, option) => {
                                  const entry = (priceBook.data ?? []).find((item) => (item.productId ?? item.id) === value);
                                  setLines((current) =>
                                    current.map((existing, position) =>
                                      position === index
                                        ? {
                                            ...existing,
                                            productId: value,
                                            description: existing.description || option?.label || '',
                                            unitRate: entry ? String(Number(entry.rate)) : existing.unitRate,
                                          }
                                        : existing,
                                    ),
                                  );
                                }}
                              />
                            ) : (
                              <span className="text-fg-secondary">{line.productId ? t('quotes.line.fromBook') : t('common.none')}</span>
                            )}
                          </td>
                          <td className="py-2 pr-3">
                            {editable ? (
                              <Input
                                value={line.description}
                                aria-label={t('quotes.line.description')}
                                onChange={(event) =>
                                  setLines((current) => current.map((existing, position) => (position === index ? { ...existing, description: event.target.value } : existing)))
                                }
                              />
                            ) : (
                              <span className="text-fg">{line.description}</span>
                            )}
                          </td>
                          <td className="py-2 pr-3 text-right">
                            {editable ? (
                              <Input
                                value={line.quantity}
                                inputMode="decimal"
                                className="tabular w-20 text-right"
                                aria-label={t('quotes.line.qty')}
                                onChange={(event) =>
                                  setLines((current) => current.map((existing, position) => (position === index ? { ...existing, quantity: event.target.value } : existing)))
                                }
                              />
                            ) : (
                              <span className="tabular">{line.quantity}</span>
                            )}
                          </td>
                          <td className="py-2 pr-3 text-right">
                            {editable ? (
                              <Input
                                value={line.unitRate}
                                inputMode="decimal"
                                className="tabular w-28 text-right"
                                aria-label={t('quotes.line.rate')}
                                onChange={(event) =>
                                  setLines((current) => current.map((existing, position) => (position === index ? { ...existing, unitRate: event.target.value } : existing)))
                                }
                              />
                            ) : (
                              <span className="tabular">{money(line.unitRate, currency)}</span>
                            )}
                          </td>
                          <td className="py-2 pr-3 text-right">
                            {editable ? (
                              <Input
                                value={line.discountPct}
                                inputMode="decimal"
                                className="tabular w-16 text-right"
                                aria-label={t('quotes.line.discount')}
                                onChange={(event) =>
                                  setLines((current) => current.map((existing, position) => (position === index ? { ...existing, discountPct: event.target.value } : existing)))
                                }
                              />
                            ) : (
                              <span className="tabular">{line.discountPct}</span>
                            )}
                          </td>
                          <td className="tabular py-2 pr-3 text-right font-medium">{money(lineTotal, currency)}</td>
                          <td className="py-2 text-right">
                            {editable && lines.length > 1 ? (
                              <button
                                type="button"
                                aria-label={t('quotes.line.remove')}
                                onClick={() => setLines((current) => current.filter((_, position) => position !== index))}
                                className="rounded-sm p-1 text-fg-muted transition-colors duration-fast hover:bg-hover hover:text-danger-fg"
                              >
                                <Trash2 className="size-4" aria-hidden />
                              </button>
                            ) : null}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>

              {editable ? (
                <Button className="mt-3" size="sm" leadingIcon={Plus} onClick={() => setLines((current) => [...current, emptyLine()])}>
                  {t('quotes.line.add')}
                </Button>
              ) : null}
            </div>
          </Card>

          <Card>
            <CardHeader title={t('quotes.terms')} />
            <div className="grid grid-cols-1 gap-3 px-4 pb-4 md:grid-cols-2">
              <FormField label={t('quotes.currency')}>
                <Select
                  value={currency}
                  disabled={!editable}
                  onValueChange={(value) => setCurrency(value as QuoteCurrency)}
                  options={QUOTE_CURRENCIES.map((value) => ({ value, label: value }))}
                />
              </FormField>
              <FormField label={t('quotes.validUntil')}>
                <DatePicker value={validUntil} disabled={!editable} onChange={setValidUntil} />
              </FormField>
              <FormField label={t('quotes.discount')}>
                <Input value={discountPct} inputMode="decimal" disabled={!editable} className="tabular" onChange={(event) => setDiscountPct(event.target.value)} />
              </FormField>
              <FormField label={t('quotes.paymentTerms')}>
                <Input value={paymentTerms} disabled={!editable} maxLength={500} onChange={(event) => setPaymentTerms(event.target.value)} />
              </FormField>
              <FormField label={t('quotes.notes')} className="md:col-span-2">
                <Textarea rows={2} value={notes} disabled={!editable} onChange={(event) => setNotes(event.target.value)} />
              </FormField>
              <FormField label={t('quotes.termsText')} className="md:col-span-2">
                <Textarea rows={4} value={terms} disabled={!editable} onChange={(event) => setTerms(event.target.value)} />
              </FormField>
            </div>
            {editable ? (
              <div className="flex justify-end px-4 pb-4">
                <Button variant="primary" loading={update.isPending} onClick={save}>
                  {t('common.save')}
                </Button>
              </div>
            ) : null}
          </Card>
        </div>

        <aside className="flex flex-col gap-4" aria-label={t('quotes.totals')}>
          <Card>
            <CardHeader title={t('quotes.totals')} />
            <dl className="grid grid-cols-[minmax(0,1fr)_auto] gap-x-4 px-4 pb-4 text-sm">
              <dt className="py-1 text-fg-muted">{t('quotes.subtotal')}</dt>
              <dd className="tabular py-1 text-right text-fg">{money(editable ? preview.subtotal : quote.subtotal, currency)}</dd>
              <dt className="py-1 text-fg-muted">{t('quotes.discountAmount')}</dt>
              <dd className="tabular py-1 text-right text-fg">{money(editable ? preview.discount : quote.discountAmount, currency)}</dd>
              <dt className="py-1 text-fg-muted">{t('quotes.net')}</dt>
              <dd className="tabular py-1 text-right text-fg">{money(editable ? preview.net : quote.netAmount, currency)}</dd>
              <dt className="py-1 text-fg-muted">{t('quotes.tax')}</dt>
              <dd className="tabular py-1 text-right text-fg">{editable ? t('quotes.taxOnSave') : money(quote.taxAmount, currency)}</dd>
              <dt className="border-t border-line py-2 font-medium text-fg">{t('quotes.total')}</dt>
              <dd className="tabular border-t border-line py-2 text-right text-base font-semibold text-fg">
                {editable ? t('quotes.taxOnSave') : money(quote.totalAmount, currency)}
              </dd>
            </dl>
          </Card>

          <Card>
            <CardHeader title={t('quotes.versions')} />
            <div className="px-4 pb-4">
              {versions.isPending ? (
                <Skeleton className="h-16" />
              ) : (
                <ol className="flex flex-col gap-1.5 text-sm" aria-label={t('quotes.versions')}>
                  {(versions.data ?? []).map((version) => (
                    <li key={version.id}>
                      <button
                        type="button"
                        onClick={() => void navigate({ to: '/quotes/$quoteId', params: { quoteId: version.id } })}
                        className={cn(
                          'flex w-full items-center justify-between gap-2 rounded-md px-2 py-1.5 text-left transition-colors duration-fast hover:bg-hover',
                          version.id === quote.id && 'bg-selected',
                        )}
                      >
                        <span className="tabular font-mono text-xs text-fg">
                          {version.number} v{version.version}
                        </span>
                        <Badge tone={QUOTE_STATUS_TONE[version.status]}>{t(QUOTE_STATUS_LABEL[version.status])}</Badge>
                      </button>
                    </li>
                  ))}
                </ol>
              )}
            </div>
          </Card>
        </aside>
      </div>

      {deciding ? <DecisionDialog approval={{ quoteId: quote.id, number: quote.number }} decision={deciding} onClose={() => setDeciding(null)} /> : null}
    </div>
  );
}
