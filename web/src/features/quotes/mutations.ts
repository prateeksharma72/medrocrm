import { useToast } from '@medro/design-system';
import { useMutation, useQueryClient, type QueryClient } from '@tanstack/react-query';
import { api } from '../../shared/api/client';
import { useT } from '../../shared/i18n/useT';
import { dealKeys } from '../deals/api';
import { quoteKeys, type QuoteCurrency } from './api';

/** Quote writes (FR-07). */

export interface QuoteLineInput {
  readonly productId?: string | null;
  readonly description?: string | null;
  readonly quantity: number;
  readonly unitRate?: number | null;
  readonly discountPct?: number;
  readonly taxable?: boolean;
}

export interface QuoteInput {
  readonly contactId?: string | null;
  readonly currency?: QuoteCurrency;
  readonly taxInclusive?: boolean;
  readonly discountPct?: number;
  readonly validUntil?: string | null;
  readonly paymentTerms?: string | null;
  readonly milestones?: Array<{ name: string; percent: number; due?: string | null }>;
  readonly notes?: string | null;
  readonly terms?: string | null;
  readonly lines?: QuoteLineInput[];
}

function settleQuote(queryClient: QueryClient, quoteId: string | undefined, opportunityId?: string): void {
  if (quoteId) void queryClient.invalidateQueries({ queryKey: quoteKeys.detail(quoteId) });
  void queryClient.invalidateQueries({ queryKey: quoteKeys.all });
  if (opportunityId) {
    void queryClient.invalidateQueries({ queryKey: quoteKeys.forDeal(opportunityId) });
    void queryClient.invalidateQueries({ queryKey: dealKeys.detail(opportunityId) });
  }
}

export function useCreateQuote() {
  const queryClient = useQueryClient();
  const toast = useToast();
  const t = useT();
  return useMutation({
    mutationFn: async (input: QuoteInput & { opportunityId: string; lines: QuoteLineInput[] }) =>
      (await api.post('/api/v1/quotes', { body: input })) as { quoteId: string; number: string; version: number },
    onSuccess: (result, input) => {
      settleQuote(queryClient, result.quoteId, input.opportunityId);
      toast({ title: t('quotes.created', { number: result.number }), tone: 'success' });
    },
  });
}

export function useUpdateQuote(opportunityId?: string) {
  const queryClient = useQueryClient();
  const toast = useToast();
  const t = useT();
  return useMutation({
    mutationFn: ({ id, patch }: { id: string; patch: QuoteInput }) => api.patch('/api/v1/quotes/{id}', { path: { id }, body: patch }),
    onSuccess: (_result, { id }) => {
      settleQuote(queryClient, id, opportunityId);
      toast({ title: t('quotes.saved'), tone: 'success' });
    },
  });
}

/**
 * FR-07.4: sending is where approval happens. A quote that trips a rule comes
 * back `pending_approval` with the triggers — a normal outcome, not an error,
 * so the rep is told why rather than shown a failure.
 */
export function useSendQuote(opportunityId?: string) {
  const queryClient = useQueryClient();
  const toast = useToast();
  const t = useT();
  return useMutation({
    mutationFn: async (id: string) =>
      (await api.post('/api/v1/quotes/{id}/send', { path: { id } })) as { status: string; triggers: Array<{ rule?: string; reason?: string }> },
    onSuccess: (result, id) => {
      settleQuote(queryClient, id, opportunityId);
      toast({
        title: result.status === 'pending_approval' ? t('quotes.sentPendingApproval') : t('quotes.sent'),
        ...(result.status === 'pending_approval' && result.triggers.length > 0
          ? { description: result.triggers.map((trigger) => trigger.reason ?? trigger.rule).filter(Boolean).join(', ') }
          : {}),
        tone: result.status === 'pending_approval' ? 'warning' : 'success',
      });
    },
  });
}

/** FR-07.4: a rejection must say what to change, which the server enforces. */
export function useDecideApproval() {
  const queryClient = useQueryClient();
  const toast = useToast();
  const t = useT();
  return useMutation({
    mutationFn: ({ id, decision, comment }: { id: string; decision: 'approve' | 'reject'; comment?: string | null }) =>
      api.post('/api/v1/quotes/{id}/approval', { path: { id }, body: { decision, ...(comment ? { comment } : {}) } }),
    onSuccess: (_result, { id, decision }) => {
      settleQuote(queryClient, id);
      void queryClient.invalidateQueries({ queryKey: quoteKeys.approvals() });
      toast({ title: decision === 'approve' ? t('quotes.approved') : t('quotes.rejected'), tone: decision === 'approve' ? 'success' : 'info' });
    },
  });
}
