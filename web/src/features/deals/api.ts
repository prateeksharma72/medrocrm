import { infiniteQueryOptions, queryOptions } from '@tanstack/react-query';
import { api } from '../../shared/api/client';

/**
 * Deals (FR-04) over the generated client. Money arrives as decimal strings and
 * stays that way until it is formatted — parsing it into a float would round
 * amounts the business cares about.
 */

export const FORECAST_CATEGORIES = ['pipeline', 'best_case', 'commit', 'omitted'] as const;
export type ForecastCategory = (typeof FORECAST_CATEGORIES)[number];

export type DealStatus = 'open' | 'won' | 'lost';
export type StageKind = 'open' | 'won' | 'lost';

export interface Stage {
  readonly id: string;
  readonly key: string;
  readonly name: string;
  readonly position: number;
  readonly probability: number;
  readonly kind: StageKind;
  readonly requiredFields: string[];
  readonly checklist: string[];
  readonly stagnationDays: number | null;
}

export interface PipelineWithStages {
  readonly id: string;
  readonly key: string;
  readonly name: string;
  readonly businessLine: 'services' | 'medroworks' | 'both';
  readonly position: number;
  readonly active: boolean;
  readonly stages: Stage[];
}

export interface BoardCard {
  readonly id: string;
  readonly name: string;
  readonly accountId: string;
  readonly ownerId: string;
  readonly amount: string;
  readonly amountBase: string;
  readonly currency: string;
  readonly probability: number;
  readonly forecastCategory: ForecastCategory;
  readonly expectedClose: string | null;
  readonly lastActivityAt: string | null;
  readonly stale: boolean;
}

export interface BoardColumn {
  readonly stageId: string;
  readonly key: string;
  readonly name: string;
  readonly position: number;
  readonly probability: number;
  readonly kind: StageKind;
  readonly count: number;
  readonly totalBase: string;
  readonly weightedBase: string;
  readonly cards: BoardCard[];
}

export interface Board {
  readonly pipeline: { id: string; key: string; name: string };
  readonly columns: BoardColumn[];
  readonly totals: { count: number; totalBase: string; weightedBase: string };
}

export interface DealRow {
  readonly id: string;
  readonly name: string;
  readonly accountId: string;
  readonly pipelineId: string;
  readonly stageId: string;
  readonly ownerId: string;
  readonly ownerTeamId: string | null;
  readonly amount: string;
  readonly currency: string;
  readonly amountBase: string;
  readonly probability: number;
  readonly forecastCategory: ForecastCategory;
  readonly expectedClose: string | null;
  readonly status: DealStatus;
  readonly businessLine: 'services' | 'medroworks' | 'both';
  readonly amountLocked: boolean;
  readonly handoffSummary: Record<string, unknown> | null;
  readonly lastActivityAt: string | null;
  readonly stageEnteredAt: string;
  readonly createdAt: string;
  readonly customFields: Record<string, unknown>;
  readonly primaryContactId?: string | null;
  readonly nextStep?: string | null;
  readonly nextStepDate?: string | null;
  readonly competitor?: string | null;
  readonly competitorId?: string | null;
  readonly lossReasonId?: string | null;
  readonly poNumber?: string | null;
  readonly dealType?: 'new' | 'renewal' | 'expansion' | null;
  readonly closedAt?: string | null;
}

/** What a stage refuses a deal for (FR-04.1): every blocker at once, never the first. */
export interface MissingItem {
  readonly kind: 'field' | 'checklist' | 'evidence';
  readonly key: string;
  readonly detail: string;
}

export interface MoveResult {
  readonly moved: boolean;
  readonly missing?: MissingItem[];
  readonly stageId?: string;
  readonly status?: DealStatus;
  readonly handoff?: Record<string, unknown> | null;
}

export interface StaleDeal {
  readonly id: string;
  readonly name: string;
  readonly ownerId: string;
  readonly stageId: string;
  readonly amountBase: string;
  readonly daysSilent: number;
  readonly expectedClose?: string | null;
}

export interface LineItem {
  readonly id: string;
  readonly productId: string | null;
  readonly description: string;
  readonly quantity: string;
  readonly unitRate: string;
  readonly discountPct: string;
  readonly lineTotal: string;
  readonly position: number;
}

export interface Product {
  readonly id: string;
  readonly name: string;
  readonly code: string | null;
  readonly unit: string;
  readonly rate: string;
  readonly currency: string;
  readonly businessLine: string | null;
  readonly active?: boolean;
}

export interface Competitor {
  readonly id: string;
  readonly name: string;
  readonly website: string | null;
}

export interface ContactRole {
  readonly contactId: string;
  readonly name: string;
  readonly role: string;
  readonly isPrimary: boolean;
  readonly email: string | null;
}

export interface StageHistoryEntry {
  readonly from: string | null;
  readonly to: string;
  readonly hours: number | null;
  readonly at: string;
}

export interface ForecastBucket {
  readonly period: string;
  readonly ownerId: string | null;
  readonly pipelineId: string | null;
  readonly count: number;
  readonly totalBase: string;
  readonly weightedBase: string;
  readonly commitBase: string;
  readonly bestCaseBase: string;
  readonly pipelineBase: string;
}

export interface Attainment {
  readonly holder: { userId: string | null; teamId: string | null };
  readonly periodStart: string;
  readonly periodEnd: string;
  readonly targetBase: string;
  readonly closedWonBase: string;
  readonly attainmentPct: number;
  readonly openWeightedBase: string;
}

export interface AccountSummary {
  readonly id: string;
  readonly name: string;
  readonly type: string | null;
  readonly industry: string | null;
  readonly hqCountry: string | null;
  readonly ownerId: string | null;
  readonly healthScore: number | null;
}

export const DEAL_PAGE_SIZE = 50;

export const dealKeys = {
  all: ['deals'] as const,
  lists: () => [...dealKeys.all, 'list'] as const,
  boards: () => [...dealKeys.all, 'board'] as const,
  detail: (id: string) => [...dealKeys.all, 'detail', id] as const,
};

export interface DealListParams {
  readonly filter?: string | undefined;
  readonly sort?: string | undefined;
}

export const dealListQuery = (params: DealListParams) =>
  infiniteQueryOptions({
    queryKey: [...dealKeys.lists(), params],
    queryFn: async ({ pageParam }) =>
      (await api.get('/api/v1/opportunities', {
        query: {
          ...(params.filter !== undefined ? { filter: params.filter } : {}),
          ...(params.sort ? { sort: params.sort } : {}),
          limit: DEAL_PAGE_SIZE,
          ...(pageParam ? { cursor: pageParam } : {}),
        },
      })) as { items: DealRow[]; nextCursor: string | null },
    initialPageParam: null as string | null,
    getNextPageParam: (page) => page.nextCursor,
  });

export interface BoardFilters {
  readonly ownerId?: string | undefined;
  readonly businessLine?: 'services' | 'medroworks' | 'both' | undefined;
  readonly minAmount?: number | undefined;
}

export const boardQuery = (pipelineKey: string, filters: BoardFilters = {}) =>
  queryOptions({
    queryKey: [...dealKeys.boards(), pipelineKey, filters],
    queryFn: async () =>
      (await api.get('/api/v1/pipelines/{key}/board', {
        path: { key: pipelineKey },
        query: {
          ...(filters.ownerId ? { ownerId: filters.ownerId } : {}),
          ...(filters.businessLine ? { businessLine: filters.businessLine } : {}),
          ...(filters.minAmount !== undefined ? { minAmount: filters.minAmount } : {}),
        },
      })) as Board,
    enabled: pipelineKey !== '',
  });

export const dealQuery = (id: string) =>
  queryOptions({
    queryKey: dealKeys.detail(id),
    queryFn: async () => (await api.get('/api/v1/opportunities/{id}', { path: { id } })) as DealRow,
  });

export const stageRequirementsQuery = (id: string, stageKey: string) =>
  queryOptions({
    queryKey: [...dealKeys.detail(id), 'requirements', stageKey],
    queryFn: async () =>
      (await api.get('/api/v1/opportunities/{id}/stage-requirements', { path: { id }, query: { stage: stageKey } })) as {
        stage: string;
        missing: MissingItem[];
      },
    enabled: stageKey !== '',
  });

export const stageHistoryQuery = (id: string) =>
  queryOptions({
    queryKey: [...dealKeys.detail(id), 'history'],
    queryFn: async () => (await api.get('/api/v1/opportunities/{id}/history', { path: { id } })) as StageHistoryEntry[],
  });

export const lineItemsQuery = (id: string) =>
  queryOptions({
    queryKey: [...dealKeys.detail(id), 'line-items'],
    queryFn: async () => (await api.get('/api/v1/opportunities/{id}/line-items', { path: { id } })) as { items: LineItem[]; total: string },
  });

export const contactRolesQuery = (id: string) =>
  queryOptions({
    queryKey: [...dealKeys.detail(id), 'contact-roles'],
    queryFn: async () => (await api.get('/api/v1/contacts/roles/{opportunityId}', { path: { opportunityId: id } })) as ContactRole[],
  });

export const staleDealsQuery = (pipelineKey: string | undefined) =>
  queryOptions({
    queryKey: [...dealKeys.all, 'stale', pipelineKey ?? 'all'],
    queryFn: async () => (await api.get('/api/v1/opportunities/stale', { query: pipelineKey ? { pipeline: pipelineKey } : {} })) as StaleDeal[],
  });

export const pipelinesWithStagesQuery = queryOptions({
  queryKey: ['pipelines', 'stages'],
  queryFn: async () => (await api.get('/api/v1/pipelines')) as PipelineWithStages[],
  staleTime: 10 * 60_000,
});

export const productsQuery = queryOptions({
  queryKey: ['products'],
  queryFn: async () => (await api.get('/api/v1/admin/pipeline/products')) as Product[],
  staleTime: 10 * 60_000,
});

export const competitorsQuery = queryOptions({
  queryKey: ['competitors'],
  queryFn: async () => (await api.get('/api/v1/admin/pipeline/competitors')) as Competitor[],
  staleTime: 10 * 60_000,
});

export const accountQuery = (id: string) =>
  queryOptions({
    queryKey: ['accounts', 'detail', id],
    queryFn: async () => (await api.get('/api/v1/accounts/{id}', { path: { id } })) as AccountSummary,
  });

export interface ForecastParams {
  readonly granularity: 'month' | 'quarter';
  readonly pipelineId?: string | undefined;
  readonly ownerId?: string | undefined;
  readonly groupByOwner?: boolean;
}

export const forecastQuery = (params: ForecastParams) =>
  queryOptions({
    queryKey: ['forecast', params],
    queryFn: async () =>
      (await api.get('/api/v1/forecast', {
        query: {
          granularity: params.granularity,
          ...(params.pipelineId ? { pipelineId: params.pipelineId } : {}),
          ...(params.ownerId ? { ownerId: params.ownerId } : {}),
          ...(params.groupByOwner ? { groupBy: 'owner' } : {}),
        },
      })) as ForecastBucket[],
  });

export const attainmentQuery = queryOptions({
  queryKey: ['quotas', 'attainment'],
  queryFn: async () => (await api.get('/api/v1/quotas/attainment')) as Attainment[],
});

/** Decimal strings from the API, formatted without ever becoming a float. */
export function money(amount: string | number, currency = 'INR', locale = 'en-IN'): string {
  const value = typeof amount === 'string' ? Number(amount) : amount;
  return new Intl.NumberFormat(locale, { style: 'currency', currency, maximumFractionDigits: 0 }).format(value);
}

export function compactMoney(amount: string | number, currency = 'INR', locale = 'en-IN'): string {
  const value = typeof amount === 'string' ? Number(amount) : amount;
  return new Intl.NumberFormat(locale, { style: 'currency', currency, notation: 'compact', maximumFractionDigits: 1 }).format(value);
}

/** The tabs on a deal record. Here rather than on the page so the route can stay lazy. */
export const DEAL_TABS = ['overview', 'lineItems', 'timeline', 'quotes', 'tasks', 'history'] as const;
export type DealTab = (typeof DEAL_TABS)[number];
