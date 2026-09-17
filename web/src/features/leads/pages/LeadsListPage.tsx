import {
  Button,
  Combobox,
  DataTable,
  DatePicker,
  Dialog,
  DialogContent,
  EmptyState,
  ErrorState,
  Avatar,
  FilterBar,
  parseFilterDsl,
  serializeFilterDsl,
  FormField,
  Input,
  Menu,
  PageHeader,
  SegmentedControl,
  Select,
  cn,
  type ColumnDef,
  type RowSelectionState,
  type SortingState,
} from '@medro/design-system';
import { useInfiniteQuery, useQuery, useSuspenseQuery } from '@tanstack/react-query';
import { getRouteApi } from '@tanstack/react-router';
import { Download, Inbox, MoreHorizontal, Plus, Save, SearchX, Tag, Trash2, UserPlus, CircleDot } from 'lucide-react';
import { useMemo, useState, type ComponentProps } from 'react';
import { describeError } from '../../../shared/api/client';
import { useCan, useMe, type Me } from '../../../shared/auth/me';
import { useIsCompact } from '../../../shared/hooks/useMediaQuery';
import { useT } from '../../../shared/i18n/useT';
import {
  LEAD_STATUSES,
  directoryQuery,
  leadListQuery,
  leadName,
  leadViewsQuery,
  picklistQuery,
  sourcesQuery,
  tagsQuery,
  type LeadListRow,
  type LeadStatus,
} from '../api';
import { LeadStatusPill, OwnerCell, STATUS_LABEL, ScoreBar, SlaPill, SourceCell } from '../components/cells';
import { LeadCards } from '../components/LeadCards';
import { CellTextEditor } from '../components/InlineText';
import { LeadQuickView } from '../components/LeadQuickView';
import { QuickCreateSheet } from '../components/QuickCreateSheet';
import { useBulkLeads, useExportLeads, useSaveView, useUpdateLead } from '../mutations';

const route = getRouteApi('/app/leads');

/** Table column → API sort field. Only these sort server-side (keyset pagination). */
const SORT_FIELD: Readonly<Record<string, string>> = {
  company: 'company',
  status: 'status',
  score: 'score',
  sla: 'sla_due_at',
  created: 'created_at',
};

function toSorting(sort: string | null | undefined): SortingState {
  if (!sort) return [];
  const desc = sort.startsWith('-');
  const field = desc ? sort.slice(1) : sort;
  const id = Object.entries(SORT_FIELD).find(([, value]) => value === field)?.[0];
  return id ? [{ id, desc }] : [];
}

/** A built-in view's `$me` / `$myTeam`, resolved so its chips read as real people in the filter bar. */
function resolvePlaceholders(filter: string | null | undefined, me: Me): string {
  if (!filter) return '';
  return filter.replaceAll('$me', me.user.id).replaceAll('$myTeam', me.user.teamId ?? '00000000-0000-0000-0000-000000000000');
}

type BulkKind = 'assign' | 'status' | 'tag' | 'delete';
interface BulkRequest {
  readonly kind: BulkKind;
  readonly ids: string[];
  readonly clear: () => void;
}

/** FR-02.11 lead lists: saved views as tabs, the filter DSL as chips, a dense table, bulk actions and a quick view. */
export function LeadsListPage() {
  const t = useT();
  const me = useMe();
  const can = useCan();
  const search = route.useSearch();
  const navigate = route.useNavigate();
  const { data: views } = useSuspenseQuery(leadViewsQuery);
  const people = useQuery(directoryQuery);
  const sources = useQuery(sourcesQuery);

  const activeView = views.find((view) => view.key === search.view) ?? views[0];
  const modified = search.filter !== undefined || search.sort !== undefined;
  const filter = search.filter ?? resolvePlaceholders(activeView?.filter, me);
  const sort = search.sort ?? activeView?.sort ?? undefined;

  const list = useInfiniteQuery(leadListQuery({ view: activeView?.key, filter: search.filter, sort: search.sort }));
  const rows = useMemo(() => list.data?.pages.flatMap((page) => page.items) ?? [], [list.data]);

  const [selection, setSelection] = useState<RowSelectionState>({});
  const [creating, setCreating] = useState(false);
  const [bulk, setBulk] = useState<BulkRequest | null>(null);
  const [savingView, setSavingView] = useState(false);
  const update = useUpdateLead();
  const exportLeads = useExportLeads();

  const canEdit = can('lead.write');
  // Below md the grid becomes cards: eight columns do not fit a phone.
  const compact = useIsCompact();

  const filterFields = useMemo<ComponentProps<typeof FilterBar>['fields']>(
    () => [
      { key: 'status', label: t('leads.filter.status'), type: 'enum', options: LEAD_STATUSES.map((status) => ({ value: status, label: t(STATUS_LABEL[status]) })) },
      { key: 'score', label: t('leads.filter.score'), type: 'number' },
      { key: 'owner_id', label: t('leads.filter.owner'), type: 'user', options: (people.data ?? []).map((person) => ({ value: person.id, label: person.fullName })) },
      {
        key: 'source_id',
        label: t('leads.filter.source'),
        type: 'enum',
        options: (sources.data ?? []).map((source) => ({ value: source.id, label: source.name })),
      },
      {
        key: 'business_line',
        label: t('leads.filter.businessLine'),
        type: 'enum',
        options: [
          { value: 'services', label: t('leads.bl.services') },
          { value: 'medroworks', label: t('leads.bl.medroworks') },
          { value: 'both', label: t('leads.bl.both') },
        ],
      },
      { key: 'company', label: t('leads.filter.company'), type: 'text' },
      { key: 'created_at', label: t('leads.filter.created'), type: 'date' },
      { key: 'sla_due_at', label: t('leads.filter.slaDue'), type: 'date' },
    ],
    [t, people.data, sources.data],
  );

  const columns = useMemo<ColumnDef<LeadListRow, unknown>[]>(
    () => [
      {
        id: 'name',
        header: t('leads.col.name'),
        size: 195,
        enableSorting: false,
        cell: ({ row }) => (
          <span className="flex min-w-0 items-center gap-2.5">
            <Avatar name={leadName(row.original)} size="sm" />
            <span className="truncate font-medium text-fg">{leadName(row.original)}</span>
          </span>
        ),
      },
      {
        id: 'company',
        accessorKey: 'company',
        header: t('leads.col.company'),
        size: 155,
        cell: ({ row }) => <span className="truncate text-fg-secondary">{row.original.company ?? t('common.none')}</span>,
        ...(canEdit
          ? { meta: { editor: ({ value, commit, cancel }) => <CellTextEditor value={value} label={t('leads.col.company')} commit={commit} cancel={cancel} /> } }
          : {}),
      },
      { id: 'status', accessorKey: 'status', header: t('leads.col.status'), size: 110, cell: ({ row }) => <LeadStatusPill status={row.original.status} /> },
      { id: 'score', accessorKey: 'score', header: t('leads.col.score'), size: 100, cell: ({ row }) => <ScoreBar score={row.original.score} /> },
      { id: 'sla', accessorKey: 'slaDueAt', header: t('leads.col.sla'), size: 110, cell: ({ row }) => <SlaPill lead={row.original} /> },
      { id: 'source', header: t('leads.col.source'), size: 105, enableSorting: false, cell: ({ row }) => <SourceCell sourceId={row.original.sourceId} /> },
      { id: 'owner', header: t('leads.col.owner'), size: 145, enableSorting: false, cell: ({ row }) => <OwnerCell ownerId={row.original.ownerId} /> },
      {
        id: 'created',
        accessorKey: 'createdAt',
        header: t('leads.col.created'),
        size: 110,
        meta: { numeric: true },
        cell: ({ row }) => <span className="truncate whitespace-nowrap text-fg-muted">{t.relative(row.original.createdAt)}</span>,
      },
      {
        id: 'actions',
        header: '',
        size: 48,
        enableSorting: false,
        cell: ({ row }) => (
          <Menu
            label={t('leads.row.actions')}
            items={[
              { key: 'open', label: t('common.open'), onSelect: () => setSearch({ lead: row.original.id }) },
              { key: 'record', label: t('leads.row.openRecord'), onSelect: () => void navigate({ to: '/leads/$leadId', params: { leadId: row.original.id } }) },
            ]}
            trigger={
              <button
                type="button"
                aria-label={t('leads.row.actionsFor', { name: leadName(row.original) })}
                className="flex size-8 items-center justify-center rounded-lg text-fg-muted transition-colors duration-fast hover:bg-hover hover:text-fg"
              >
                <MoreHorizontal className="size-4" aria-hidden />
              </button>
            }
          />
        ),
      },
    ],
    [t, canEdit, navigate],
  );

  const setSearch = (patch: Partial<typeof search>) => void navigate({ search: (previous) => ({ ...previous, ...patch }), replace: true });

  // The quick dropdowns and the chips edit the same DSL, so the URL stays the
  // single source of truth for what the list is showing.
  const clauses = useMemo(() => parseFilterDsl(filter), [filter]);
  const clauseValue = (field: string) => clauses.find((clause) => clause.field === field && clause.operator === 'eq')?.value;
  const setClause = (field: string, value: string | undefined) => {
    const rest = clauses.filter((clause) => !(clause.field === field && clause.operator === 'eq'));
    const next = value ? [...rest, { field, operator: 'eq' as const, value }] : rest;
    setSelection({});
    setSearch({ filter: serializeFilterDsl(next) });
  };

  const onSortingChange = (updater: SortingState | ((old: SortingState) => SortingState)) => {
    const next = typeof updater === 'function' ? updater(toSorting(sort)) : updater;
    const first = next[0];
    const field = first ? SORT_FIELD[first.id] : undefined;
    if (first && !field) return;
    setSearch({ sort: first && field ? `${first.desc ? '-' : ''}${field}` : undefined });
  };

  const resetView = () => setSearch({ filter: undefined, sort: undefined });
  const hasAnyFilter = filter !== '';

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col gap-4 px-6 pb-6 pt-4">
      <PageHeader
        title={t('leads.title')}
        description={t('leads.subtitle')}
        actions={
          <>
            {can('export.bulk') ? (
              <Button size="sm" leadingIcon={Download} loading={exportLeads.isPending} onClick={() => exportLeads.mutate()}>
                {t('leads.bulk.export')}
              </Button>
            ) : null}
            {canEdit ? (
              <Button size="sm" variant="primary" leadingIcon={Plus} onClick={() => setCreating(true)}>
                {t('leads.new')}
              </Button>
            ) : null}
          </>
        }
      />

      <SegmentedControl label={t('leads.views.label')}>
          {views.map((view) => {
            const active = view.key === activeView?.key;
            return (
              <button
                key={view.id}
                type="button"
                role="tab"
                aria-selected={active}
                onClick={() => {
                  setSelection({});
                  void navigate({ search: { view: view.key } });
                }}
                className={cn(
                  'flex h-9 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full px-4 text-sm font-medium transition-colors duration-fast',
                  active ? 'bg-selected text-fg-link' : 'text-fg-secondary hover:bg-hover hover:text-fg',
                )}
              >
                {view.name}
                {active && modified ? <CircleDot className="size-3" aria-label={t('leads.views.modified')} /> : null}
              </button>
            );
          })}
      </SegmentedControl>

      <FilterBar
        fields={filterFields}
        value={filter}
        search={{
          label: t('leads.filter.search'),
          placeholder: t('leads.filter.searchPlaceholder'),
          value: clauseValue('company') ?? '',
          onChange: (next) => setClause('company', next.trim() || undefined),
        }}
        quick={[
          {
            key: 'status',
            label: t('leads.filter.status'),
            value: clauseValue('status'),
            onChange: (next) => setClause('status', next),
            options: LEAD_STATUSES.map((status) => ({ value: status, label: t(STATUS_LABEL[status]) })),
          },
          {
            key: 'source',
            label: t('leads.filter.source'),
            value: clauseValue('source_id'),
            onChange: (next) => setClause('source_id', next),
            options: (sources.data ?? []).map((source) => ({ value: source.id, label: source.name })),
          },
          {
            key: 'owner',
            label: t('leads.filter.owner'),
            value: clauseValue('owner_id'),
            onChange: (next) => setClause('owner_id', next),
            options: (people.data ?? []).map((person) => ({ value: person.id, label: person.fullName })),
          },
        ]}
          onChange={(dsl) => {
            setSelection({});
            setSearch({ filter: dsl });
          }}
          trailing={
            modified ? (
              <div className="flex items-center gap-1">
                <Button size="sm" variant="ghost" onClick={resetView}>
                  {t('leads.views.reset')}
                </Button>
                <Button size="sm" leadingIcon={Save} onClick={() => setSavingView(true)}>
                  {t('leads.views.save')}
                </Button>
              </div>
            ) : null
          }
        />

      <div className="flex min-h-0 flex-1 flex-col">
        {list.isError ? (
          <div className="flex flex-1 items-center justify-center p-8">
            <ErrorState
              title={describeError(list.error).title}
              {...(describeError(list.error).detail ? { description: describeError(list.error).detail } : {})}
              {...(describeError(list.error).requestId ? { requestId: describeError(list.error).requestId } : {})}
              onRetry={() => void list.refetch()}
            />
          </div>
        ) : compact ? (
          <LeadCards
            rows={rows}
            loading={list.isPending}
            hasMore={Boolean(list.hasNextPage)}
            loadingMore={list.isFetchingNextPage}
            onLoadMore={() => void list.fetchNextPage()}
            onOpen={(lead) => setSearch({ lead: lead.id })}
          />
        ) : (
          <DataTable
            className="min-h-0 flex-1"
            ariaLabel={t('leads.title')}
            data={rows}
            columns={columns}
            getRowId={(row) => row.id}
            loading={list.isPending}
            fetchingMore={list.isFetchingNextPage}
            onEndReached={() => {
              if (list.hasNextPage && !list.isFetchingNextPage) void list.fetchNextPage();
            }}
            sorting={toSorting(sort)}
            onSortingChange={onSortingChange}
            onRowOpen={(row) => setSearch({ lead: row.id })}
            activeRowId={search.lead ?? null}
            selectable={canEdit}
            rowSelection={selection}
            onRowSelectionChange={setSelection}
            onCellEdit={async (row, columnId, value) => {
              if (columnId !== 'company') return;
              const next = typeof value === 'string' && value.trim() !== '' ? value.trim() : null;
              if (next === row.company) return;
              await update.mutateAsync({ id: row.id, patch: { company: next } });
            }}
            bulkActions={(ids, clear) => (
              <div className="flex flex-wrap items-center gap-2">
                <span className="tabular text-sm font-medium text-fg">{t('leads.bulk.selected', { count: ids.length })}</span>
                {can('deal.reassign') ? (
                  <Button size="sm" leadingIcon={UserPlus} onClick={() => setBulk({ kind: 'assign', ids, clear })}>
                    {t('leads.bulk.assign')}
                  </Button>
                ) : null}
                <Button size="sm" leadingIcon={CircleDot} onClick={() => setBulk({ kind: 'status', ids, clear })}>
                  {t('leads.bulk.status')}
                </Button>
                <Button size="sm" leadingIcon={Tag} onClick={() => setBulk({ kind: 'tag', ids, clear })}>
                  {t('leads.bulk.tag')}
                </Button>
                {me.capabilities['lead.delete'] === 'all' ? (
                  <Button size="sm" variant="danger" leadingIcon={Trash2} onClick={() => setBulk({ kind: 'delete', ids, clear })}>
                    {t('leads.bulk.delete')}
                  </Button>
                ) : null}
                <Button size="sm" variant="ghost" onClick={clear}>
                  {t('leads.bulk.clear')}
                </Button>
              </div>
            )}
            empty={
              hasAnyFilter ? (
                <EmptyState
                  icon={SearchX}
                  title={t('leads.empty.title')}
                  description={t('leads.empty.filtered')}
                  action={
                    <Button onClick={() => void navigate({ search: { view: activeView?.key, filter: '' } })}>{t('leads.empty.clear')}</Button>
                  }
                />
              ) : (
                <EmptyState
                  icon={Inbox}
                  title={t('leads.empty.noneTitle')}
                  description={t('leads.empty.noneBody')}
                  {...(canEdit ? { action: <Button variant="primary" leadingIcon={Plus} onClick={() => setCreating(true)}>{t('leads.new')}</Button> } : {})}
                />
              )
            }
          />
        )}
      </div>

      <LeadQuickView leadId={search.lead ?? null} onClose={() => setSearch({ lead: undefined })} />
      {creating ? <QuickCreateSheet onClose={() => setCreating(false)} /> : null}
      {bulk ? <BulkDialog request={bulk} onClose={() => setBulk(null)} /> : null}
      {savingView ? (
        <SaveViewDialog
          filter={filter}
          sort={sort ?? null}
          onClose={() => setSavingView(false)}
          onSaved={(key) => {
            setSavingView(false);
            void navigate({ search: { view: key } });
          }}
        />
      ) : null}
    </div>
  );
}

/** FR-02.14 bulk assign / status / tag / delete — queued on the server, progress reported back. */
function BulkDialog({ request, onClose }: { request: BulkRequest; onClose: () => void }) {
  const t = useT();
  const bulk = useBulkLeads();
  const people = useQuery({ ...directoryQuery, enabled: request.kind === 'assign' });
  const tags = useQuery({ ...tagsQuery, enabled: request.kind === 'tag' });
  const [ownerId, setOwnerId] = useState<string | null>(null);
  const [status, setStatus] = useState<LeadStatus | undefined>(undefined);
  const [tagId, setTagId] = useState<string | undefined>(undefined);
  const [reasonId, setReasonId] = useState<string | undefined>(undefined);
  const [until, setUntil] = useState<string | null>(null);
  const reasons = useQuery({ ...picklistQuery('unqualified_reason'), enabled: status === 'unqualified' });

  const ready =
    request.kind === 'assign'
      ? Boolean(ownerId)
      : request.kind === 'status'
        ? Boolean(status) && (status !== 'unqualified' || Boolean(reasonId)) && (status !== 'nurture' || Boolean(until))
        : request.kind === 'tag'
          ? Boolean(tagId)
          : true;

  const submit = () => {
    const body = {
      action: request.kind,
      leadIds: request.ids,
      ...(request.kind === 'assign' && ownerId ? { ownerId } : {}),
      ...(request.kind === 'status' && status ? { status } : {}),
      ...(request.kind === 'status' && status === 'unqualified' && reasonId ? { unqualifiedReasonId: reasonId } : {}),
      ...(request.kind === 'status' && status === 'nurture' && until ? { nurtureUntil: until } : {}),
      ...(request.kind === 'tag' && tagId ? { tagId } : {}),
    };
    bulk.mutate(body, {
      onSuccess: () => {
        request.clear();
        onClose();
      },
    });
  };

  const title =
    request.kind === 'assign'
      ? t('leads.bulk.assignTo')
      : request.kind === 'status'
        ? t('leads.bulk.statusTo')
        : request.kind === 'tag'
          ? t('leads.bulk.tagWith')
          : t('leads.bulk.deleteTitle', { count: request.ids.length });

  return (
    <Dialog open onOpenChange={(open) => (open ? undefined : onClose())}>
      <DialogContent
        size="sm"
        title={title}
        description={request.kind === 'delete' ? t('leads.bulk.deleteBody') : t('leads.bulk.selected', { count: request.ids.length })}
        footer={
          <>
            <Button onClick={onClose}>{t('common.cancel')}</Button>
            <Button variant={request.kind === 'delete' ? 'danger' : 'primary'} disabled={!ready} loading={bulk.isPending} onClick={submit}>
              {request.kind === 'delete' ? t('leads.bulk.delete') : t('leads.bulk.apply')}
            </Button>
          </>
        }
      >
        {request.kind === 'assign' ? (
          <FormField label={t('leads.col.owner')} required>
            <Combobox
              value={ownerId}
              onChange={(value) => setOwnerId(value)}
              options={(people.data ?? []).map((person) => ({ value: person.id, label: person.fullName }))}
              loading={people.isPending}
              searchPlaceholder={t('leads.owner.search')}
            />
          </FormField>
        ) : request.kind === 'status' ? (
          <div className="flex flex-col gap-4">
            <FormField label={t('leads.col.status')} required>
              <Select
                value={status}
                onValueChange={(value) => setStatus(value as LeadStatus)}
                options={LEAD_STATUSES.filter((value) => value !== 'converted').map((value) => ({ value, label: t(STATUS_LABEL[value]) }))}
              />
            </FormField>
            {status === 'unqualified' ? (
              <FormField label={t('leads.status.reason')} required>
                <Select
                  value={reasonId}
                  onValueChange={setReasonId}
                  placeholder={t('leads.status.reasonPlaceholder')}
                  options={(reasons.data ?? []).map((reason) => ({ value: reason.id, label: reason.label }))}
                />
              </FormField>
            ) : null}
            {status === 'nurture' ? (
              <FormField label={t('leads.status.nurtureUntil')} required help={t('leads.status.nurtureHelp')}>
                <DatePicker value={until} onChange={setUntil} />
              </FormField>
            ) : null}
          </div>
        ) : request.kind === 'tag' ? (
          <FormField label={t('leads.field.tags')} required>
            <Select value={tagId} onValueChange={setTagId} options={(tags.data ?? []).map((tag) => ({ value: tag.id, label: tag.name }))} />
          </FormField>
        ) : null}
      </DialogContent>
    </Dialog>
  );
}

/** FR-02.11 "saved custom views per user": the current chips and sort, under a name. */
function SaveViewDialog({ filter, sort, onClose, onSaved }: { filter: string; sort: string | null; onClose: () => void; onSaved: (key: string) => void }) {
  const t = useT();
  const save = useSaveView();
  const [name, setName] = useState('');
  const key =
    name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '_')
      .replace(/^[^a-z]+/, '')
      .replace(/_+$/, '')
      .slice(0, 63) || 'view';

  return (
    <Dialog open onOpenChange={(open) => (open ? undefined : onClose())}>
      <DialogContent
        size="sm"
        title={t('leads.views.save')}
        footer={
          <>
            <Button onClick={onClose}>{t('common.cancel')}</Button>
            <Button
              variant="primary"
              disabled={name.trim() === ''}
              loading={save.isPending}
              onClick={() => save.mutate({ key, name: name.trim(), filter: filter || null, sort }, { onSuccess: () => onSaved(key) })}
            >
              {t('common.save')}
            </Button>
          </>
        }
      >
        <FormField label={t('leads.views.name')} required>
          <Input value={name} maxLength={120} onChange={(event) => setName(event.target.value)} />
        </FormField>
      </DialogContent>
    </Dialog>
  );
}
