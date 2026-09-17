import { Avatar, DataTable, EmptyState, ErrorState, FilterBar, cn, type ColumnDef, type SortingState } from '@medro/design-system';
import { useInfiniteQuery, useQuery } from '@tanstack/react-query';
import { getRouteApi } from '@tanstack/react-router';
import { Building2 } from 'lucide-react';
import { useMemo, type ComponentProps } from 'react';
import { describeError } from '../../../shared/api/client';
import { useT } from '../../../shared/i18n/useT';
import { directoryQuery, territoriesQuery } from '../../leads/api';
import { OwnerCell } from '../../leads/components/cells';
import { ACCOUNT_TYPES, accountListQuery, type AccountRow } from '../api';

const route = getRouteApi('/app/accounts');

const SORT_FIELD: Readonly<Record<string, string>> = {
  name: 'name',
  employees: 'employee_count',
  health: 'health_score',
  created: 'created_at',
};

function toSorting(sort: string | undefined): SortingState {
  if (!sort) return [];
  const desc = sort.startsWith('-');
  const field = desc ? sort.slice(1) : sort;
  const id = Object.entries(SORT_FIELD).find(([, value]) => value === field)?.[0];
  return id ? [{ id, desc }] : [];
}

/** FR-03.1: the account list, with the same filter DSL as every other list. */
export function AccountsListPage() {
  const t = useT();
  const search = route.useSearch();
  const navigate = route.useNavigate();
  const people = useQuery(directoryQuery);
  const territories = useQuery(territoriesQuery);
  const list = useInfiniteQuery(accountListQuery({ filter: search.filter, sort: search.sort }));
  const rows = useMemo(() => list.data?.pages.flatMap((page) => page.items) ?? [], [list.data]);

  const setSearch = (patch: Partial<typeof search>) => void navigate({ search: (previous) => ({ ...previous, ...patch }), replace: true });

  const filterFields = useMemo<ComponentProps<typeof FilterBar>['fields']>(
    () => [
      { key: 'type', label: t('accounts.col.type'), type: 'enum', options: ACCOUNT_TYPES.map((value) => ({ value, label: t(`accounts.type.${value}`) })) },
      { key: 'name', label: t('accounts.col.name'), type: 'text' },
      { key: 'industry', label: t('accounts.col.industry'), type: 'text' },
      { key: 'employee_count', label: t('accounts.col.employees'), type: 'number' },
      { key: 'health_score', label: t('accounts.col.health'), type: 'number' },
      { key: 'owner_id', label: t('accounts.col.owner'), type: 'user', options: (people.data ?? []).map((person) => ({ value: person.id, label: person.fullName })) },
      { key: 'territory_id', label: t('accounts.col.territory'), type: 'enum', options: (territories.data ?? []).map((territory) => ({ value: territory.id, label: territory.name })) },
      { key: 'created_at', label: t('leads.filter.created'), type: 'date' },
    ],
    [t, people.data, territories.data],
  );

  const columns = useMemo<ColumnDef<AccountRow, unknown>[]>(
    () => [
            {
        id: 'name',
        accessorKey: 'name',
        header: t('accounts.col.name'),
        size: 260,
        cell: ({ row }) => (
          <span className="flex min-w-0 items-center gap-2.5">
            <Avatar name={row.original.name} size="sm" />
            <span className="truncate font-medium text-fg">{row.original.name}</span>
          </span>
        ),
      },
      {
        id: 'type',
        header: t('accounts.col.type'),
        size: 120,
        enableSorting: false,
        cell: ({ row }) => <span className="text-sm capitalize text-fg-secondary">{t(`accounts.type.${row.original.type}`)}</span>,
      },
      { id: 'industry', header: t('accounts.col.industry'), size: 160, enableSorting: false, cell: ({ row }) => <span className="truncate text-sm text-fg-secondary">{row.original.industry ?? t('common.none')}</span> },
      {
        id: 'employees',
        accessorKey: 'employeeCount',
        header: t('accounts.col.employees'),
        size: 110,
        meta: { numeric: true },
        cell: ({ row }) => <span className="tabular">{row.original.employeeCount ?? t('common.none')}</span>,
      },
      {
        id: 'health',
        accessorKey: 'healthScore',
        header: t('accounts.col.health'),
        size: 110,
        meta: { numeric: true },
        cell: ({ row }) => <HealthCell score={row.original.healthScore} />,
      },
      { id: 'owner', header: t('accounts.col.owner'), size: 170, enableSorting: false, cell: ({ row }) => <OwnerCell ownerId={row.original.ownerId} /> },
      {
        id: 'created',
        accessorKey: 'createdAt',
        header: t('leads.col.created'),
        size: 120,
        meta: { numeric: true },
        cell: ({ row }) => <span className="text-fg-muted">{t.relative(row.original.createdAt)}</span>,
      },
    ],
    [t],
  );

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex flex-col gap-3 px-6 pb-2 pt-4">
        <h1 className="text-3xl font-semibold tracking-tight text-fg">{t('accounts.title')}</h1>
        <FilterBar fields={filterFields} value={search.filter ?? ''} onChange={(dsl) => setSearch({ filter: dsl })} />
      </div>

      <div className="flex min-h-0 flex-1 flex-col">
        {list.isError ? (
          <div className="flex flex-1 items-center justify-center p-8">
            <ErrorState title={describeError(list.error).title} onRetry={() => void list.refetch()} />
          </div>
        ) : (
          <DataTable
            className="min-h-0 flex-1"
            ariaLabel={t('accounts.title')}
            data={rows}
            columns={columns}
            getRowId={(row) => row.id}
            loading={list.isPending}
            fetchingMore={list.isFetchingNextPage}
            onEndReached={() => {
              if (list.hasNextPage && !list.isFetchingNextPage) void list.fetchNextPage();
            }}
            sorting={toSorting(search.sort)}
            onSortingChange={(updater) => {
              const next = typeof updater === 'function' ? updater(toSorting(search.sort)) : updater;
              const first = next[0];
              const field = first ? SORT_FIELD[first.id] : undefined;
              if (first && !field) return;
              setSearch({ sort: first && field ? `${first.desc ? '-' : ''}${field}` : undefined });
            }}
            onRowOpen={(row) => void navigate({ to: '/accounts/$accountId', params: { accountId: row.id } })}
            empty={<EmptyState icon={Building2} title={t('accounts.empty.title')} description={t('accounts.empty.body')} />}
          />
        )}
      </div>
    </div>
  );
}

/** FR-03.4's health score: the number, with a bar that only helps scanning. */
export function HealthCell({ score }: { score: number | null }) {
  const t = useT();
  if (score === null) return <span className="text-sm text-fg-muted">{t('common.none')}</span>;
  const tone = score >= 70 ? 'bg-success' : score >= 40 ? 'bg-warning' : 'bg-danger';
  return (
    <span className="flex items-center justify-end gap-2" role="img" aria-label={t('accounts.healthAria', { score })}>
      <span className="tabular text-sm text-fg">{score}</span>
      <span aria-hidden className="h-1.5 w-12 overflow-hidden rounded-full bg-inset">
        <span className={cn('block h-full rounded-full', tone)} style={{ width: `${Math.max(0, Math.min(100, score))}%` }} />
      </span>
    </span>
  );
}
