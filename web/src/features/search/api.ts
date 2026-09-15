import { keepPreviousData, queryOptions } from '@tanstack/react-query';
import { Building2, Columns3, Contact, StickyNote, UserPlus, type LucideIcon } from 'lucide-react';
import { api } from '../../shared/api/client';
import type { MessageKey } from '../../shared/i18n/messages';

/** Global search (FR-12.1): grouped, ACL-filtered on the server, typeahead in the palette. */

export const SEARCH_TYPES = ['lead', 'contact', 'account', 'opportunity', 'note'] as const;
export type SearchType = (typeof SEARCH_TYPES)[number];

export interface SearchHit {
  readonly id: string;
  readonly type: SearchType;
  readonly title: string;
  readonly subtitle: string | null;
  readonly relatedType?: string;
  readonly relatedId?: string;
}

export type SearchResult = Partial<Record<SearchType, SearchHit[]>>;

export const SEARCH_TYPE_LABEL: Record<SearchType, MessageKey> = {
  lead: 'search.type.lead',
  contact: 'search.type.contact',
  account: 'search.type.account',
  opportunity: 'search.type.opportunity',
  note: 'search.type.note',
};

export const SEARCH_TYPE_ICON: Record<SearchType, LucideIcon> = {
  lead: UserPlus,
  contact: Contact,
  account: Building2,
  opportunity: Columns3,
  note: StickyNote,
};

/** The server refuses shorter queries; the client does not ask. */
export const MIN_QUERY = 2;

export const searchQuery = (q: string, options: { types?: readonly SearchType[] | undefined; limit?: number } = {}) =>
  queryOptions({
    queryKey: ['search', q, options.types ?? 'all', options.limit ?? 5],
    queryFn: async () =>
      (await api.get('/api/v1/search', {
        query: {
          q,
          ...(options.types?.length ? { types: options.types.join(',') } : {}),
          ...(options.limit ? { limit: options.limit } : {}),
        },
      })) as SearchResult,
    enabled: q.trim().length >= MIN_QUERY,
    placeholderData: keepPreviousData,
    staleTime: 30_000,
  });

function recordHref(type: string | undefined, id: string | undefined): string | null {
  if (!type || !id) return null;
  switch (type) {
    case 'lead':
      return `/leads/${id}`;
    case 'contact':
      return `/contacts/${id}`;
    case 'account':
      return `/accounts/${id}`;
    case 'opportunity':
    case 'deal':
      return `/deals/${id}`;
    default:
      return null;
  }
}

/** Where a hit opens. A note opens the record it hangs off. */
export function hitHref(hit: SearchHit): string | null {
  return hit.type === 'note' ? recordHref(hit.relatedType, hit.relatedId) : recordHref(hit.type, hit.id);
}
