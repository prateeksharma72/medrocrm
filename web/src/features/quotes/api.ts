import { infiniteQueryOptions, queryOptions } from '@tanstack/react-query';
import { api } from '../../shared/api/client';

/** Quotes, approvals and the price book (FR-07). */

export const QUOTE_CURRENCIES = ['INR', 'AED', 'USD'] as const;
export type QuoteCurrency = (typeof QUOTE_CURRENCIES)[number];

export type QuoteStatus = 'draft' | 'pending_approval' | 'approved' | 'rejected' | 'sent' | 'accepted' | 'declined' | 'expired';

export interface QuoteLine {
  readonly productId: string | null;
  readonly priceId?: string | null;
  readonly description: string;
  readonly unit: string | null;
  readonly quantity: string;
  readonly unitRate: string;
  readonly discountPct: string;
  readonly lineTotal: number | string;
  readonly taxable?: boolean;
}

/** Why an approval was raised: the rules that fired, as the server stored them. */
export type ApprovalReason = string | { triggers?: Array<{ rule?: string; reason?: string }> } | null;

export interface QuoteApproval {
  readonly id: string;
  readonly status: 'pending' | 'approved' | 'rejected';
  readonly requestedBy: string | null;
  readonly decidedBy: string | null;
  readonly decidedAt: string | null;
  readonly comment: string | null;
  readonly reason: ApprovalReason;
  readonly createdAt: string;
}

/** The reason as a sentence. It is stored as JSON, so rendering it raw would break the page. */
export function approvalReasonText(reason: ApprovalReason): string {
  if (!reason) return '';
  if (typeof reason === 'string') return reason;
  return (reason.triggers ?? [])
    .map((trigger) => trigger.reason ?? trigger.rule)
    .filter(Boolean)
    .join(', ');
}

export interface Quote {
  readonly id: string;
  readonly opportunityId: string;
  readonly accountId: string;
  readonly contactId: string | null;
  readonly ownerId: string | null;
  readonly number: string;
  readonly version: number;
  readonly status: QuoteStatus;
  readonly currency: QuoteCurrency;
  readonly taxInclusive: boolean;
  readonly discountPct: number;
  readonly subtotal: number;
  readonly discountAmount: number;
  readonly netAmount: number;
  readonly taxAmount: number;
  readonly totalAmount: number;
  readonly totalAmountBase: number;
  readonly validUntil: string | null;
  readonly paymentTerms: string | null;
  readonly milestones: Array<{ name: string; percent: number; due?: string | null }>;
  readonly notes: string | null;
  readonly terms: string | null;
  readonly hasPdf: boolean;
  readonly sentAt: string | null;
  readonly createdAt: string;
}

export interface QuoteDetail extends Quote {
  readonly lines: QuoteLine[];
  readonly approvals: QuoteApproval[];
}

export interface PendingApproval {
  readonly approvalId: string;
  readonly quoteId: string;
  readonly number: string;
  readonly version: number;
  readonly totalAmount?: number | string;
  readonly currency?: string;
  readonly requestedBy?: string | null;
  readonly reason?: ApprovalReason;
  readonly createdAt?: string;
}

export interface PriceBookEntry {
  readonly id: string;
  readonly productId?: string;
  readonly name: string;
  readonly unit: string | null;
  readonly rate: string | number;
  readonly currency: string;
  readonly family?: string | null;
}

export interface QuoteListParams {
  readonly status?: QuoteStatus | undefined;
}

export const quoteKeys = {
  all: ['quotes'] as const,
  list: (params: QuoteListParams) => [...quoteKeys.all, 'list', params] as const,
  detail: (id: string) => [...quoteKeys.all, 'detail', id] as const,
  forDeal: (opportunityId: string) => ['quotes', 'for-opportunity', opportunityId] as const,
  approvals: () => [...quoteKeys.all, 'approvals'] as const,
};

export const quoteListQuery = (params: QuoteListParams) =>
  infiniteQueryOptions({
    queryKey: quoteKeys.list(params),
    queryFn: async ({ pageParam }) =>
      (await api.get('/api/v1/quotes', {
        query: {
          ...(params.status ? { status: params.status } : {}),
          limit: 50,
          ...(pageParam ? { cursor: pageParam } : {}),
        },
      })) as { items: Quote[]; nextCursor: string | null },
    initialPageParam: null as string | null,
    getNextPageParam: (page) => page.nextCursor,
  });

export const quotesForDealQuery = (opportunityId: string) =>
  queryOptions({
    queryKey: quoteKeys.forDeal(opportunityId),
    queryFn: async () => (await api.get('/api/v1/quotes', { query: { opportunityId } })) as Quote[],
  });

export const quoteQuery = (id: string) =>
  queryOptions({
    queryKey: quoteKeys.detail(id),
    queryFn: async () => (await api.get('/api/v1/quotes/{id}', { path: { id } })) as QuoteDetail,
  });

export const pendingApprovalsQuery = queryOptions({
  queryKey: quoteKeys.approvals(),
  queryFn: async () => (await api.get('/api/v1/approvals/pending')) as PendingApproval[],
});

export const priceBookQuery = (family?: 'services' | 'medroworks') =>
  queryOptions({
    queryKey: ['price-book', family ?? 'all'],
    queryFn: async () => (await api.get('/api/v1/price-book', { query: family ? { family } : {} })) as PriceBookEntry[],
    staleTime: 10 * 60_000,
  });

/** A signed URL for the rendered PDF of this version (FR-07.3). */
export async function quotePdfUrl(id: string): Promise<{ url: string; filename?: string }> {
  return (await api.get('/api/v1/quotes/{id}/pdf', { path: { id } })) as { url: string; filename?: string };
}

/** What the totals will be before the server applies tax — enough to price a line while typing. */
export function previewTotals(
  lines: ReadonlyArray<{ quantity: string; unitRate: string; discountPct: string }>,
  quoteDiscountPct: number,
): { subtotal: number; discount: number; net: number } {
  const subtotal = lines.reduce((sum, line) => {
    const quantity = Number(line.quantity) || 0;
    const rate = Number(line.unitRate) || 0;
    const lineDiscount = Number(line.discountPct) || 0;
    return sum + quantity * rate * (1 - lineDiscount / 100);
  }, 0);
  const discount = subtotal * ((quoteDiscountPct || 0) / 100);
  return { subtotal, discount, net: subtotal - discount };
}
