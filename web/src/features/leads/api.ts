import { infiniteQueryOptions, queryOptions } from '@tanstack/react-query';
import { api } from '../../shared/api/client';

/**
 * Leads (FR-02) over the generated client.
 *
 * The client types request paths and parameters from OpenAPI; response bodies
 * are declared here, next to the one feature that reads them.
 */

export const LEAD_STATUSES = ['new', 'contacted', 'working', 'qualified', 'converted', 'unqualified', 'nurture'] as const;
export type LeadStatus = (typeof LEAD_STATUSES)[number];

/** FR-02.6 — mirrors the server's transition table so the menu offers only legal moves. */
export const LEAD_TRANSITIONS: Readonly<Record<LeadStatus, readonly LeadStatus[]>> = {
  new: ['contacted', 'working', 'unqualified', 'nurture'],
  contacted: ['working', 'qualified', 'unqualified', 'nurture'],
  working: ['qualified', 'contacted', 'unqualified', 'nurture'],
  qualified: ['converted', 'working', 'unqualified', 'nurture'],
  converted: [],
  unqualified: ['new', 'contacted', 'nurture'],
  nurture: ['new', 'contacted', 'working', 'unqualified'],
};

export type BusinessLine = 'services' | 'medroworks' | 'both';

/** Record tabs, in the order they appear; also the `?tab=` values the router accepts. */
export const LEAD_TABS = ['overview', 'timeline', 'tasks', 'notes', 'files', 'history'] as const;
export type LeadTab = (typeof LEAD_TABS)[number];

export interface LeadListRow {
  readonly id: string;
  readonly firstName: string | null;
  readonly lastName: string | null;
  readonly company: string | null;
  readonly status: LeadStatus;
  readonly score: number;
  readonly ownerId: string | null;
  readonly ownerTeamId: string | null;
  readonly sourceId: string;
  readonly slaDueAt: string | null;
  readonly slaFirstTouchAt: string | null;
  readonly slaBreachedAt: string | null;
  readonly createdAt: string;
  readonly customFields: Record<string, unknown>;
}

export interface LeadRecord extends LeadListRow {
  readonly website: string | null;
  readonly linkedinUrl: string | null;
  readonly campaign: string | null;
  readonly companyDomain: string | null;
  readonly subSourceId: string | null;
  readonly businessLine: BusinessLine;
  readonly serviceInterest: string[] | null;
  readonly territoryId: string | null;
  readonly scoreBreakdown: ScoreBreakdown | null;
  readonly budget: string | null;
  readonly authority: string | null;
  readonly need: string | null;
  readonly timeline: string | null;
  readonly icpChecklist: Record<string, unknown>;
  readonly painPoints: string | null;
  readonly currentTool: string | null;
  readonly techStack: string[] | null;
  readonly decisionDate: string | null;
  readonly competitor: string | null;
  readonly unqualifiedReasonId: string | null;
  readonly nurtureUntil: string | null;
  readonly convertedAt: string | null;
  readonly updatedAt: string;
  readonly emails: string[];
  readonly phones: string[];
  readonly tags: Tag[];
  readonly redirectedFrom?: string;
}

export interface ScoreBreakdown {
  readonly icp?: number;
  readonly engagement?: number;
  readonly rules?: ReadonlyArray<{ key: string; label?: string; bucket?: string; points: number }>;
  readonly [key: string]: unknown;
}

export interface SavedView {
  readonly id: string;
  readonly key: string;
  readonly name: string;
  readonly filter: string | null;
  readonly sort: string | null;
  readonly isSystem: boolean;
  readonly position: number;
}

export interface Tag {
  readonly id: string;
  readonly name: string;
  readonly colour: string | null;
}

export interface DirectoryUser {
  readonly id: string;
  readonly fullName: string;
  readonly teamId: string | null;
  readonly roleKey: string;
}

export interface LeadSource {
  readonly id: string;
  readonly key: string;
  readonly name: string;
  readonly active: boolean;
  readonly subSources: ReadonlyArray<{ id: string; key: string; name: string; active: boolean }>;
}

export interface PicklistValue {
  readonly id: string;
  readonly value: string;
  readonly label: string;
  readonly position: number;
}

export interface DuplicateCandidate {
  readonly leadId: string;
  readonly firstName: string | null;
  readonly lastName: string | null;
  readonly company: string | null;
  readonly status: LeadStatus;
  readonly ownerId: string | null;
  readonly createdAt: string;
  readonly reason: 'email' | 'phone' | 'company_domain' | 'fuzzy_name_company';
  readonly confidence: number;
}

export interface ScoreHistoryEntry {
  readonly score: number;
  readonly scoreIcp: number;
  readonly scoreEngagement: number;
  readonly breakdown: ScoreBreakdown | null;
  readonly reason: string;
  readonly createdAt: string;
}

export interface Territory {
  readonly id: string;
  readonly name: string;
  readonly code: string;
  readonly timezone: string;
}

export interface Pipeline {
  readonly id: string;
  readonly key: string;
  readonly name: string;
  readonly businessLine: BusinessLine;
  readonly active: boolean;
}

export interface LeadListParams {
  readonly view?: string | undefined;
  readonly filter?: string | undefined;
  readonly sort?: string | undefined;
}

export const LEAD_PAGE_SIZE = 50;

export const leadKeys = {
  all: ['leads'] as const,
  lists: () => [...leadKeys.all, 'list'] as const,
  list: (params: LeadListParams) => [...leadKeys.lists(), params] as const,
  detail: (id: string) => [...leadKeys.all, 'detail', id] as const,
};

export const leadListQuery = (params: LeadListParams) =>
  infiniteQueryOptions({
    queryKey: leadKeys.list(params),
    queryFn: async ({ pageParam }) =>
      (await api.get('/api/v1/leads', {
        query: {
          ...(params.view ? { view: params.view } : {}),
          // An empty filter is meaningful: it clears a view's own filter.
          ...(params.filter !== undefined ? { filter: params.filter } : {}),
          ...(params.sort ? { sort: params.sort } : {}),
          limit: LEAD_PAGE_SIZE,
          ...(pageParam ? { cursor: pageParam } : {}),
        },
      })) as { items: LeadListRow[]; nextCursor: string | null },
    initialPageParam: null as string | null,
    getNextPageParam: (page) => page.nextCursor,
  });

export const leadViewsQuery = queryOptions({
  queryKey: [...leadKeys.all, 'views'],
  queryFn: async () => (await api.get('/api/v1/leads/views')) as SavedView[],
  staleTime: 5 * 60_000,
});

export const leadQuery = (id: string) =>
  queryOptions({
    queryKey: leadKeys.detail(id),
    queryFn: async () => (await api.get('/api/v1/leads/{id}', { path: { id } })) as LeadRecord,
  });

export const leadDuplicatesQuery = (id: string) =>
  queryOptions({
    queryKey: [...leadKeys.detail(id), 'duplicates'],
    queryFn: async () => (await api.get('/api/v1/leads/{id}/duplicates', { path: { id } })) as DuplicateCandidate[],
  });

export const scoreHistoryQuery = (id: string) =>
  queryOptions({
    queryKey: [...leadKeys.detail(id), 'score-history'],
    queryFn: async () => (await api.get('/api/v1/leads/{id}/score-history', { path: { id } })) as ScoreHistoryEntry[],
  });

export const tagsQuery = queryOptions({
  queryKey: [...leadKeys.all, 'tags'],
  queryFn: async () => (await api.get('/api/v1/leads/tags')) as Tag[],
  staleTime: 5 * 60_000,
});

export const sourcesQuery = queryOptions({
  queryKey: ['lead-sources'],
  queryFn: async () => (await api.get('/api/v1/admin/lead/sources')) as LeadSource[],
  staleTime: 10 * 60_000,
});

export const directoryQuery = queryOptions({
  queryKey: ['users', 'directory'],
  queryFn: async () => (await api.get('/api/v1/users/directory')) as DirectoryUser[],
  staleTime: 10 * 60_000,
});

export const territoriesQuery = queryOptions({
  queryKey: ['territories'],
  queryFn: async () => (await api.get('/api/v1/territories')) as Territory[],
  staleTime: 10 * 60_000,
});

export const pipelinesQuery = queryOptions({
  queryKey: ['pipelines'],
  queryFn: async () => (await api.get('/api/v1/pipelines')) as Pipeline[],
  staleTime: 10 * 60_000,
});

export const picklistQuery = (key: string) =>
  queryOptions({
    queryKey: ['picklists', key],
    queryFn: async () => (await api.get('/api/v1/picklists/{key}/values', { path: { key } })) as PicklistValue[],
    staleTime: 10 * 60_000,
  });

export function leadName(lead: Pick<LeadListRow, 'firstName' | 'lastName' | 'company'>): string {
  const person = [lead.firstName, lead.lastName].filter(Boolean).join(' ').trim();
  return person || lead.company || 'Unnamed lead';
}
