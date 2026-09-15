import { useToast } from '@medro/design-system';
import { useMutation, useQueryClient, type QueryClient } from '@tanstack/react-query';
import { api } from '../../shared/api/client';
import { useT } from '../../shared/i18n/useT';
import { accountKeys, contactKeys, type Account360, type AccountType, type ConsentBasis, type ConsentChannel, type ContactDetail } from './api';

/** Account, contact and subscription writes (FR-03). */

export interface AccountPatch {
  readonly name?: string;
  readonly legalName?: string | null;
  readonly website?: string | null;
  readonly industry?: string | null;
  readonly employeeCount?: number | null;
  readonly hqCountry?: string | null;
  readonly type?: AccountType;
  readonly ownerId?: string | null;
  readonly territoryId?: string | null;
  readonly parentAccountId?: string | null;
  readonly healthScore?: number | null;
}

function settleAccount(queryClient: QueryClient, id: string): void {
  void queryClient.invalidateQueries({ queryKey: accountKeys.view(id) });
  void queryClient.invalidateQueries({ queryKey: accountKeys.detail(id) });
  void queryClient.invalidateQueries({ queryKey: accountKeys.lists() });
}

export function useUpdateAccount() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ id, patch }: { id: string; patch: AccountPatch }) => api.patch('/api/v1/accounts/{id}', { path: { id }, body: patch }),
    onMutate: async ({ id, patch }) => {
      await queryClient.cancelQueries({ queryKey: accountKeys.view(id) });
      const previous = queryClient.getQueryData<Account360>(accountKeys.view(id));
      if (previous) {
        queryClient.setQueryData<Account360>(accountKeys.view(id), { ...previous, account: { ...previous.account, ...patch } as Account360['account'] });
      }
      return { previous };
    },
    onError: (_error, { id }, context) => {
      if (context?.previous) queryClient.setQueryData(accountKeys.view(id), context.previous);
    },
    onSettled: (_data, _error, { id }) => settleAccount(queryClient, id),
  });
}

export interface ContactPatch {
  readonly firstName?: string;
  readonly lastName?: string | null;
  readonly title?: string | null;
  readonly buyingRole?: string | null;
  readonly linkedinUrl?: string | null;
  readonly preferredChannel?: 'email' | 'whatsapp' | 'phone' | 'linkedin' | null;
  readonly ownerId?: string | null;
}

export function useUpdateContact() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ id, patch }: { id: string; patch: ContactPatch }) => api.patch('/api/v1/contacts/{id}', { path: { id }, body: patch }),
    onMutate: async ({ id, patch }) => {
      await queryClient.cancelQueries({ queryKey: contactKeys.detail(id) });
      const previous = queryClient.getQueryData<ContactDetail>(contactKeys.detail(id));
      if (previous) queryClient.setQueryData<ContactDetail>(contactKeys.detail(id), { ...previous, ...patch });
      return { previous };
    },
    onError: (_error, { id }, context) => {
      if (context?.previous) queryClient.setQueryData(contactKeys.detail(id), context.previous);
    },
    onSettled: (_data, _error, { id }) => {
      void queryClient.invalidateQueries({ queryKey: contactKeys.detail(id) });
      void queryClient.invalidateQueries({ queryKey: contactKeys.lists() });
    },
  });
}

/**
 * FR-03.7: consent is recorded, never toggled. Each change carries its lawful
 * basis and where it came from, and the history is what the contact record shows.
 */
export function useRecordConsent() {
  const queryClient = useQueryClient();
  const toast = useToast();
  const t = useT();
  return useMutation({
    mutationFn: ({ id, ...body }: { id: string; channel: ConsentChannel; granted: boolean; basis: ConsentBasis; source: string; note?: string | null }) =>
      api.post('/api/v1/contacts/{id}/consent', { path: { id }, body }),
    onSuccess: (_data, { id, granted }) => {
      void queryClient.invalidateQueries({ queryKey: contactKeys.detail(id) });
      toast({ title: granted ? t('contacts.consent.granted') : t('contacts.consent.withdrawn'), tone: 'success' });
    },
  });
}

export function useCreateSubscription() {
  const queryClient = useQueryClient();
  const toast = useToast();
  const t = useT();
  return useMutation({
    mutationFn: (body: {
      accountId: string;
      plan: string;
      employeeCount: number;
      startDate: string;
      renewalDate?: string | null;
      foundingPartner?: boolean;
      status?: 'trial' | 'active' | 'past_due' | 'churned';
    }) => api.post('/api/v1/subscriptions', { body }),
    onSuccess: (_data, { accountId }) => {
      settleAccount(queryClient, accountId);
      toast({ title: t('accounts.subscription.created'), tone: 'success' });
    },
  });
}

export function useUpdateSubscription() {
  const queryClient = useQueryClient();
  const toast = useToast();
  const t = useT();
  return useMutation({
    mutationFn: ({ id, patch }: { id: string; accountId: string; patch: { plan?: string; employeeCount?: number; renewalDate?: string; status?: 'trial' | 'active' | 'past_due' | 'churned' } }) =>
      api.patch('/api/v1/subscriptions/{id}', { path: { id }, body: patch }),
    onSuccess: (_data, { accountId }) => {
      settleAccount(queryClient, accountId);
      toast({ title: t('accounts.subscription.saved'), tone: 'success' });
    },
  });
}
