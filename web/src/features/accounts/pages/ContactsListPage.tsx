import { Avatar, Badge, DataTable, EmptyState, ErrorState, FilterBar, type ColumnDef, type SortingState } from '@medro/design-system';
import { useInfiniteQuery, useQuery } from '@tanstack/react-query';
import { getRouteApi } from '@tanstack/react-router';
import { Contact } from 'lucide-react';
import { useMemo, type ComponentProps } from 'react';
import { describeError } from '../../../shared/api/client';
import { useT } from '../../../shared/i18n/useT';
import { directoryQuery, picklistQuery } from '../../leads/api';
import { OwnerCell } from '../../leads/components/cells';
import { contactListQuery, contactName, type ContactRow } from '../api';

const route = getRouteApi('/app/contacts');

const SORT_FIELD: Readonly<Record<string, string>> = { name: 'first_name', created: 'created_at' };

function toSorting(sort: string | undefined): SortingState {
  if (!sort) return [];
  const desc = sort.startsWith('-');
  const field = desc ? sort.slice(1) : sort;
  const id = Object.entries(SORT_FIELD).find(([, value]) => value === field)?.[0];
  return id ? [{ id, desc }] : [];
}

/** FR-03.2: the contact list, filtered by the same DSL and consent state. */
export function ContactsListPage() {
  const t = useT();
  const search = route.useSearch();
  const navigate = route.useNavigate();
  const people = useQuery(directoryQuery);
  const roles = useQuery(picklistQuery('buying_role'));
  const list = useInfiniteQuery(contactListQuery({ filter: search.filter, sort: search.sort }));
  const rows = useMemo(() => list.data?.pages.flatMap((page) => page.items) ?? [], [list.data]);

  const setSearch = (patch: Partial<typeof search>) => void navigate({ search: (previous) => ({ ...previous, ...patch }), replace: true });

  const filterFields = useMemo<ComponentProps<typeof FilterBar>['fields']>(
    () => [
      { key: 'first_name', label: t('contacts.col.name'), type: 'text' },
      { key: 'title', label: t('contacts.col.title'), type: 'text' },
      {
        key: 'buying_role',
        label: t('contacts.col.buyingRole'),
        type: 'enum',
        options: (roles.data ?? []).map((role) => ({ value: role.value, label: role.label })),
      },
      { key: 'consent_email', label: t('contacts.filter.consentEmail'), type: 'boolean' },
      { key: 'owner_id', label: t('accounts.col.owner'), type: 'user', options: (people.data ?? []).map((person) => ({ value: person.id, label: person.fullName })) },
      { key: 'created_at', label: t('leads.filter.created'), type: 'date' },
    ],
    [t, people.data, roles.data],
  );

  const columns = useMemo<ColumnDef<ContactRow, unknown>[]>(
    () => [
            {
        id: 'name',
        accessorKey: 'firstName',
        header: t('contacts.col.name'),
        size: 220,
        cell: ({ row }) => (
          <span className="flex min-w-0 items-center gap-2.5">
            <Avatar name={contactName(row.original)} size="sm" />
            <span className="truncate font-medium text-fg">{contactName(row.original)}</span>
          </span>
        ),
      },
      { id: 'title', header: t('contacts.col.title'), size: 200, enableSorting: false, cell: ({ row }) => <span className="truncate text-sm text-fg-secondary">{row.original.title ?? t('common.none')}</span> },
      {
        id: 'buyingRole',
        header: t('contacts.col.buyingRole'),
        size: 150,
        enableSorting: false,
        cell: ({ row }) => (row.original.buyingRole ? <Badge tone="neutral">{row.original.buyingRole.replace(/_/g, ' ')}</Badge> : <span className="text-sm text-fg-muted">{t('common.none')}</span>),
      },
      {
        id: 'consent',
        header: t('contacts.col.consent'),
        size: 170,
        enableSorting: false,
        cell: ({ row }) => <ConsentSummary contact={row.original} />,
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
        <h1 className="text-3xl font-semibold tracking-tight text-fg">{t('contacts.title')}</h1>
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
            ariaLabel={t('contacts.title')}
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
            onRowOpen={(row) => void navigate({ to: '/contacts/$contactId', params: { contactId: row.id } })}
            empty={<EmptyState icon={Contact} title={t('contacts.empty.title')} description={t('contacts.empty.body')} />}
          />
        )}
      </div>
    </div>
  );
}

/** Consent at a glance: which channels may be used, and whether they unsubscribed. */
function ConsentSummary({ contact }: { contact: ContactRow }) {
  const t = useT();
  if (contact.unsubscribedAt) return <Badge tone="danger">{t('contacts.consent.unsubscribed')}</Badge>;
  const allowed = [contact.consentEmail ? t('contacts.channel.email') : null, contact.consentWhatsapp ? t('contacts.channel.whatsapp') : null, contact.consentCall ? t('contacts.channel.call') : null].filter(Boolean);
  if (allowed.length === 0) return <span className="text-sm text-fg-muted">{t('contacts.consent.none')}</span>;
  return <span className="truncate text-sm text-fg-secondary">{allowed.join(', ')}</span>;
}
