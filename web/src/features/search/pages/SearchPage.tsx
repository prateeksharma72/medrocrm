import { Card, CardHeader, EmptyState, ErrorState, FormField, Input, Segmented, Skeleton } from '@medro/design-system';
import { useQuery } from '@tanstack/react-query';
import { getRouteApi, useRouter } from '@tanstack/react-router';
import { SearchX } from 'lucide-react';
import { useEffect, useState } from 'react';
import { describeError } from '../../../shared/api/client';
import { useDebounced } from '../../../shared/hooks/useDebounced';
import { useT } from '../../../shared/i18n/useT';
import { MIN_QUERY, SEARCH_TYPES, SEARCH_TYPE_ICON, SEARCH_TYPE_LABEL, hitHref, searchQuery, type SearchType } from '../api';

const route = getRouteApi('/app/search');

/**
 * FR-12.1: every match the reader may open, grouped by record type. The query
 * and the type filter live in the URL, so a search can be shared or bookmarked.
 */
export function SearchPage() {
  const t = useT();
  const router = useRouter();
  const search = route.useSearch();
  const navigate = route.useNavigate();
  const [term, setTerm] = useState(search.q ?? '');
  const debounced = useDebounced(term.trim(), 250);

  useEffect(() => {
    if (debounced !== (search.q ?? '')) {
      void navigate({ search: (previous) => ({ ...previous, q: debounced || undefined }), replace: true });
    }
  }, [debounced, navigate, search.q]);

  const q = search.q ?? '';
  const results = useQuery(searchQuery(q, { types: search.type ? [search.type] : undefined, limit: 20 }));
  const groups = SEARCH_TYPES.map((type) => [type, results.data?.[type] ?? []] as const).filter(([, hits]) => hits.length > 0);

  return (
    <div className="flex flex-col gap-4 px-6 pb-6 pt-4">
      <h1 className="text-3xl font-semibold tracking-tight text-fg">{t('search.title')}</h1>

      <div className="flex max-w-3xl flex-col gap-3">
        <FormField label={t('search.label')}>
          <Input type="search" value={term} placeholder={t('search.placeholder')} onChange={(event) => setTerm(event.target.value)} />
        </FormField>
        <Segmented
          label={t('search.filter')}
          value={search.type ?? 'all'}
          onChange={(next) => void navigate({ search: (previous) => ({ ...previous, type: next === 'all' ? undefined : (next as SearchType) }), replace: true })}
          options={[{ value: 'all', label: t('search.type.all') }, ...SEARCH_TYPES.map((type) => ({ value: type, label: t(SEARCH_TYPE_LABEL[type]) }))]}
          className="w-fit"
        />
      </div>

      <div className="flex max-w-3xl flex-col gap-4">
        {q.length < MIN_QUERY ? (
          <p className="text-sm text-fg-muted">{t('search.minLength')}</p>
        ) : results.isPending ? (
          <Skeleton className="h-40" />
        ) : results.isError ? (
          <ErrorState title={describeError(results.error).title} onRetry={() => void results.refetch()} />
        ) : groups.length === 0 ? (
          <Card>
            <EmptyState icon={SearchX} title={t('search.empty.title')} description={t('search.empty.body')} />
          </Card>
        ) : (
          groups.map(([type, hits]) => {
            const Icon = SEARCH_TYPE_ICON[type];
            const label = t(SEARCH_TYPE_LABEL[type]);
            return (
              <Card key={type}>
                <CardHeader title={label} description={t('search.count', { count: hits.length })} />
                <ul aria-label={label} className="flex flex-col px-2 pb-2">
                  {hits.map((hit) => {
                    const href = hitHref(hit);
                    const body = (
                      <>
                        <Icon className="mt-0.5 size-4 shrink-0 text-fg-muted" aria-hidden />
                        <span className="min-w-0 flex-1">
                          <span className="block truncate text-sm font-medium text-fg">{hit.title || t('dashboard.none')}</span>
                          {hit.subtitle ? <span className="block truncate text-xs text-fg-secondary">{hit.subtitle}</span> : null}
                        </span>
                      </>
                    );
                    return (
                      <li key={`${hit.type}-${hit.id}`}>
                        {href ? (
                          <a
                            href={href}
                            onClick={(event) => {
                              event.preventDefault();
                              void router.navigate({ href });
                            }}
                            className="flex items-start gap-3 rounded-md px-2 py-2 transition-colors duration-fast hover:bg-hover"
                          >
                            {body}
                          </a>
                        ) : (
                          <div className="flex items-start gap-3 px-2 py-2">{body}</div>
                        )}
                      </li>
                    );
                  })}
                </ul>
              </Card>
            );
          })
        )}
      </div>
    </div>
  );
}
