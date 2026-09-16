import { infiniteQueryOptions, queryOptions } from '@tanstack/react-query';
import { api } from '../../shared/api/client';

/** Accounts, contacts and the MedroWorks subscription (FR-03). */

export const ACCOUNT_TYPES = ['prospect', 'customer', 'partner', 'vendor', 'competitor'] as const;
export type AccountType = (typeof ACCOUNT_TYPES)[number];

export const CONSENT_CHANNELS = ['email', 'whatsapp', 'call', 'sms'] as const;
export type ConsentChannel = (typeof CONSENT_CHANNELS)[number];

export const CONSENT_BASES = ['consent', 'legitimate_interest', 'contract', 'legal_obligation'] as const;
export type ConsentBasis = (typeof CONSENT_BASES)[number];

export interface AccountRow {
  readonly id: string;
  readonly name: string;
  readonly legalName: string | null;
  readonly type: AccountType;
  readonly industry: string | null;
  readonly employeeCount: number | null;
  readonly hqCountry: string | null;
  readonly territoryId: string | null;
  readonly ownerId: string | null;
  readonly ownerTeamId: string | null;
  readonly parentAccountId: string | null;
  readonly healthScore: number | null;
  readonly createdAt: string;
  readonly customFields: Record<string, unknown>;
  readonly website?: string | null;
  readonly lastActivityAt?: string | null;
}

export interface SubscriptionRow {
  readonly id: string;
  readonly accountId: string;
  readonly plan: string;
  readonly employeeCount: number;
  readonly mrr: string;
  readonly currency: string;
  readonly ratePerEmployee: string | null;
  readonly foundingPartner?: boolean;
  readonly tenantRef: string | null;
  readonly startDate: string;
  readonly renewalDate: string | null;
  readonly status: 'trial' | 'active' | 'past_due' | 'churned';
  readonly ownerId: string | null;
}

export interface MrrQuote {
  readonly mrr: number;
  readonly ratePerEmployee: number;
  readonly basis: string;
}

/** The 360 view returns a contact already named, not first and last parts. */
export interface AccountContact {
  readonly id: string;
  readonly name: string;
  readonly title: string | null;
  readonly buyingRole: string | null;
  readonly emails: string[];
  readonly consentEmail?: boolean;
  readonly unsubscribedAt?: string | null;
}

export interface AccountPanel {
  readonly key: string;
  readonly items: unknown[];
  readonly summary?: Record<string, unknown>;
}

export interface Account360 {
  readonly account: AccountRow;
  readonly domains: string[];
  readonly contacts: AccountContact[];
  readonly subscription: SubscriptionRow | null;
  readonly engagements: unknown[];
  readonly hierarchy: { children: Array<{ id: string; name: string; type: string; openValue: number }>; rolledUpOpenValue: number };
  readonly panels: Record<string, AccountPanel>;
}

export interface ContactRow {
  readonly id: string;
  readonly accountId: string;
  readonly firstName: string;
  readonly lastName: string | null;
  readonly title: string | null;
  readonly buyingRole: string | null;
  readonly ownerId: string | null;
  readonly ownerTeamId: string | null;
  readonly consentEmail: boolean;
  readonly consentWhatsapp: boolean;
  readonly consentCall: boolean;
  readonly unsubscribedAt: string | null;
  readonly createdAt: string;
  readonly customFields: Record<string, unknown>;
  readonly linkedinUrl?: string | null;
  readonly preferredChannel?: string | null;
  readonly timezone?: string | null;
}

export interface ConsentEntry {
  readonly channel: ConsentChannel;
  readonly granted: boolean;
  readonly basis: ConsentBasis;
  readonly source: string;
  readonly note: string | null;
  readonly occurredAt: string;
}

export interface ContactDetail extends ContactRow {
  readonly emails: Array<{ email: string; isPrimary: boolean }>;
  readonly phones: Array<{ e164: string; isPrimary: boolean }>;
  readonly consent: ConsentEntry[];
}

export const PAGE_SIZE = 50;

export const accountKeys = {
  all: ['accounts'] as const,
  lists: () => [...accountKeys.all, 'list'] as const,
  detail: (id: string) => [...accountKeys.all, 'detail', id] as const,
  view: (id: string) => [...accountKeys.all, 'view', id] as const,
};

export const contactKeys = {
  all: ['contacts'] as const,
  lists: () => [...contactKeys.all, 'list'] as const,
  detail: (id: string) => [...contactKeys.all, 'detail', id] as const,
};

export interface ListParams {
  readonly filter?: string | undefined;
  readonly sort?: string | undefined;
}

export const accountListQuery = (params: ListParams) =>
  infiniteQueryOptions({
    queryKey: [...accountKeys.lists(), params],
    queryFn: async ({ pageParam }) =>
      (await api.get('/api/v1/accounts', {
        query: {
          ...(params.filter !== undefined ? { filter: params.filter } : {}),
          ...(params.sort ? { sort: params.sort } : {}),
          limit: PAGE_SIZE,
          ...(pageParam ? { cursor: pageParam } : {}),
        },
      })) as { items: AccountRow[]; nextCursor: string | null },
    initialPageParam: null as string | null,
    getNextPageParam: (page) => page.nextCursor,
  });

/** FR-03.3: the 360 view — the account, its contacts, subscription, hierarchy and every registered panel. */
export const account360Query = (id: string) =>
  queryOptions({
    queryKey: accountKeys.view(id),
    queryFn: async () => (await api.get('/api/v1/accounts/{id}', { path: { id }, query: { view: 'full' } })) as Account360,
  });

export const accountChildrenQuery = (id: string) =>
  queryOptions({
    queryKey: [...accountKeys.detail(id), 'children'],
    queryFn: async () =>
      (await api.get('/api/v1/accounts/{id}/children', { path: { id } })) as {
        children: Array<{ id: string; name: string; type: string; openValue: number }>;
        rolledUpOpenValue: number;
      },
  });

export const accountPanelQuery = (id: string, key: string) =>
  queryOptions({
    queryKey: [...accountKeys.detail(id), 'panel', key],
    queryFn: async () => (await api.get('/api/v1/accounts/{id}/panels/{key}', { path: { id, key } })) as AccountPanel,
  });

export const contactListQuery = (params: ListParams) =>
  infiniteQueryOptions({
    queryKey: [...contactKeys.lists(), params],
    queryFn: async ({ pageParam }) =>
      (await api.get('/api/v1/contacts', {
        query: {
          ...(params.filter !== undefined ? { filter: params.filter } : {}),
          ...(params.sort ? { sort: params.sort } : {}),
          limit: PAGE_SIZE,
          ...(pageParam ? { cursor: pageParam } : {}),
        },
      })) as { items: ContactRow[]; nextCursor: string | null },
    initialPageParam: null as string | null,
    getNextPageParam: (page) => page.nextCursor,
  });

export const contactQuery = (id: string) =>
  queryOptions({
    queryKey: contactKeys.detail(id),
    queryFn: async () => (await api.get('/api/v1/contacts/{id}', { path: { id } })) as ContactDetail,
  });

/** FR-03.5: what a headcount costs, straight from the price book, without writing anything. */
export const mrrQuoteQuery = (employees: number, foundingPartner: boolean) =>
  queryOptions({
    queryKey: ['subscriptions', 'quote', employees, foundingPartner],
    queryFn: async () =>
      (await api.get('/api/v1/subscriptions/quote', { query: { employees, foundingPartner: foundingPartner ? 'true' : 'false' } })) as MrrQuote,
    enabled: employees > 0,
    staleTime: 60_000,
  });

export function contactName(contact: Pick<ContactRow, 'firstName' | 'lastName'>): string {
  return [contact.firstName, contact.lastName].filter(Boolean).join(' ').trim();
}

/** Days until a renewal; negative once it is past. */
export function daysUntil(date: string | null | undefined): number | null {
  if (!date) return null;
  const target = new Date(`${date}T00:00:00Z`).getTime();
  return Math.round((target - Date.now()) / 86_400_000);
}

/** Record tabs, here rather than on the pages so the routes can stay lazy. */
export const ACCOUNT_TABS = ['overview', 'contacts', 'deals', 'timeline', 'tasks', 'subscription', 'files'] as const;
export type AccountTab = (typeof ACCOUNT_TABS)[number];

export const CONTACT_TABS = ['overview', 'timeline', 'tasks', 'files'] as const;
export type ContactTab = (typeof CONTACT_TABS)[number];
