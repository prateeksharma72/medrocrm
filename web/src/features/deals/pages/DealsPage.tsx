import { Combobox, DataTable, EmptyState, ErrorState, Skeleton, cn, type ColumnDef, type SortingState } from '@medro/design-system';
import { useInfiniteQuery, useQuery, useSuspenseQuery, type UseQueryResult } from '@tanstack/react-query';
import { getRouteApi } from '@tanstack/react-router';
import { Clock, Columns3, Inbox, List } from 'lucide-react';
import { useMemo, useState } from 'react';
import { describeError } from '../../../shared/api/client';
import { useT } from '../../../shared/i18n/useT';
import { directoryQuery } from '../../leads/api';
import { OwnerCell, useDirectory } from '../../leads/components/cells';
import {
  boardQuery,
  compactMoney,
  dealListQuery,
  money,
  pipelinesWithStagesQuery,
  staleDealsQuery,
  type BoardCard,
  type DealRow,
  type MissingItem,
  type StaleDeal,
  type Stage,
} from '../api';
import { DealStatusPill, ForecastDot, StaleBadge } from '../components/cells';
import { ExitCriteriaDialog } from '../components/ExitCriteriaDialog';
import { KanbanBoard } from '../components/KanbanBoard';
import { useMoveStage } from '../mutations';

const route = getRouteApi('/app/deals');

const SORT_FIELD: Readonly<Record<string, string>> = {
  name: 'name',
  amount: 'amount_base',
  close: 'expected_close',
  probability: 'probability',
  created: 'created_at',
};

function toSorting(sort: string | undefined): SortingState {
  if (!sort) return [];
  const desc = sort.startsWith('-');
  const field = desc ? sort.slice(1) : sort;
  const id = Object.entries(SORT_FIELD).find(([, value]) => value === field)?.[0];
  return id ? [{ id, desc }] : [];
}

/**
 * FR-04.3 board and FR-04.4 list, over one pipeline at a time. Pipeline, view,
 * owner filter and sort all live in the URL, so a board someone is looking at
 * is a link they can send.
 */
export function DealsPage() {
  const t = useT();
  const search = route.useSearch();
  const navigate = route.useNavigate();
  const { data: pipelines } = useSuspenseQuery(pipelinesWithStagesQuery);
  const people = useQuery(directoryQuery);
  const move = useMoveStage();

  const active = pipelines.find((pipeline) => pipeline.key === search.pipeline) ?? pipelines[0];
  const view = search.view ?? 'board';
  // Memoised: the board, the stepper and the columns all key off this list.
  const stages = useMemo(() => active?.stages ?? [], [active]);

  const board = useQuery({
    ...boardQuery(active?.key ?? '', { ownerId: search.owner, ...(search.minAmount !== undefined ? { minAmount: search.minAmount } : {}) }),
    enabled: view === 'board' && Boolean(active),
  });
  const list = useInfiniteQuery({
    ...dealListQuery({
      filter: [
        active ? `pipeline_id:eq:${active.id}` : null,
        search.owner ? `owner_id:eq:${search.owner}` : null,
        search.status ? `status:eq:${search.status}` : 'status:eq:open',
      ]
        .filter(Boolean)
        .join(','),
      sort: search.sort,
    }),
    enabled: view === 'list' && Boolean(active),
  });
  const stale = useQuery({ ...staleDealsQuery(active?.key), enabled: view === 'stale' && Boolean(active) });

  const [blocked, setBlocked] = useState<{ deal: DealRow | BoardCard; stage: Stage; missing: MissingItem[] } | null>(null);

  const setSearch = (patch: Partial<typeof search>) => void navigate({ search: (previous) => ({ ...previous, ...patch }), replace: true });

  /** A refused move comes back as `moved: false` with the blockers; that opens the dialog. */
  const onMove = (card: BoardCard, stage: Stage) => {
    move.mutate(
      { id: card.id, stageKey: stage.key, stageId: stage.id },
      {
        onSuccess: (result) => {
          if (!result.moved) setBlocked({ deal: card, stage, missing: result.missing ?? [] });
        },
      },
    );
  };

  const rows = useMemo(() => list.data?.pages.flatMap((page) => page.items) ?? [], [list.data]);
  const stageById = useMemo(() => new Map(stages.map((stage) => [stage.id, stage])), [stages]);

  const columns = useMemo<ColumnDef<DealRow, unknown>[]>(
    () => [
      { id: 'name', accessorKey: 'name', header: t('deals.col.name'), size: 240, cell: ({ row }) => <span className="truncate font-medium text-fg">{row.original.name}</span> },
      {
        id: 'stage',
        header: t('deals.col.stage'),
        size: 150,
        enableSorting: false,
        cell: ({ row }) => <span className="truncate text-sm text-fg-secondary">{stageById.get(row.original.stageId)?.name ?? '—'}</span>,
      },
      {
        id: 'amount',
        accessorKey: 'amountBase',
        header: t('deals.col.amount'),
        size: 140,
        meta: { numeric: true },
        cell: ({ row }) => <span className="tabular">{money(row.original.amount, row.original.currency)}</span>,
      },
      {
        id: 'probability',
        accessorKey: 'probability',
        header: t('deals.col.probability'),
        size: 110,
        meta: { numeric: true },
        cell: ({ row }) => (
          <span className="flex items-center justify-end gap-1.5">
            <ForecastDot category={row.original.forecastCategory} />
            <span className="tabular">{t('deals.card.probability', { probability: row.original.probability })}</span>
          </span>
        ),
      },
      {
        id: 'close',
        accessorKey: 'expectedClose',
        header: t('deals.col.close'),
        size: 130,
        meta: { numeric: true },
        cell: ({ row }) => <span className="tabular text-fg-secondary">{row.original.expectedClose ? t.date(row.original.expectedClose, { dateStyle: 'medium' }) : t('common.none')}</span>,
      },
      { id: 'owner', header: t('deals.col.owner'), size: 170, enableSorting: false, cell: ({ row }) => <OwnerCell ownerId={row.original.ownerId} /> },
      { id: 'status', header: t('deals.col.status'), size: 110, enableSorting: false, cell: ({ row }) => <DealStatusPill status={row.original.status} /> },
    ],
    [t, stageById],
  );

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col">
      <div className="flex flex-col gap-3 border-b border-line bg-surface px-6 pb-3 pt-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h1 className="text-xl font-semibold text-fg">{t('deals.title')}</h1>
          <div className="flex items-center gap-2">
            <div className="w-56">
              <Combobox
                value={search.owner ?? null}
                onChange={(value) => setSearch({ owner: value ?? undefined })}
                options={(people.data ?? []).map((person) => ({ value: person.id, label: person.fullName }))}
                placeholder={t('deals.filter.allOwners')}
                searchPlaceholder={t('leads.owner.search')}
                aria-label={t('deals.filter.owner')}
                clearable
              />
            </div>
            <div role="group" aria-label={t('deals.view')} className="flex gap-1 rounded-lg bg-inset p-1">
              {(
                [
                  ['board', t('deals.view.board'), Columns3],
                  ['list', t('deals.view.list'), List],
                  ['stale', t('deals.view.stale'), Clock],
                ] as const
              ).map(([key, label, Icon]) => (
                <button
                  key={key}
                  type="button"
                  aria-pressed={view === key}
                  onClick={() => setSearch({ view: key })}
                  className={cn(
                    'flex h-8 items-center gap-1.5 rounded-md px-2.5 text-sm font-medium transition-colors duration-fast',
                    view === key ? 'bg-surface text-fg shadow-sm' : 'text-fg-secondary hover:text-fg',
                  )}
                >
                  <Icon className="size-4" aria-hidden />
                  {label}
                </button>
              ))}
            </div>
          </div>
        </div>

        <div role="tablist" aria-label={t('deals.pipelines')} className="-mx-1 flex items-center gap-1 overflow-x-auto px-1">
          {pipelines
            .filter((pipeline) => pipeline.active)
            .map((pipeline) => (
              <button
                key={pipeline.id}
                type="button"
                role="tab"
                aria-selected={pipeline.key === active?.key}
                onClick={() => setSearch({ pipeline: pipeline.key })}
                className={cn(
                  'h-8 shrink-0 whitespace-nowrap rounded-md px-3 text-sm font-medium transition-colors duration-fast',
                  pipeline.key === active?.key ? 'bg-selected text-fg-link' : 'text-fg-secondary hover:bg-hover hover:text-fg',
                )}
              >
                {pipeline.name}
              </button>
            ))}
          {board.data ? (
            <span className="tabular ml-auto shrink-0 text-xs text-fg-muted">
              {t('deals.totals', { count: board.data.totals.count, total: compactMoney(board.data.totals.totalBase), weighted: compactMoney(board.data.totals.weightedBase) })}
            </span>
          ) : null}
        </div>
      </div>

      <div className="flex min-h-0 min-w-0 flex-1 flex-col">
        {view === 'board' ? (
          board.isError ? (
            <BoardError error={board.error} retry={() => void board.refetch()} />
          ) : (
            <KanbanBoard board={board.data} stages={stages} loading={board.isPending} onMove={onMove} />
          )
        ) : view === 'list' ? (
          list.isError ? (
            <BoardError error={list.error} retry={() => void list.refetch()} />
          ) : (
            <DataTable
              className="min-h-0 flex-1"
              ariaLabel={t('deals.title')}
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
              onRowOpen={(row) => void navigate({ to: '/deals/$dealId', params: { dealId: row.id } })}
              empty={<EmptyState icon={Inbox} title={t('deals.empty.title')} description={t('deals.empty.body')} />}
            />
          )
        ) : (
          <StaleList stale={stale} />
        )}
      </div>

      {blocked ? (
        <ExitCriteriaDialog
          deal={'status' in blocked.deal ? (blocked.deal as DealRow) : ({ ...(blocked.deal as BoardCard), status: 'open' } as unknown as DealRow)}
          stage={blocked.stage}
          missing={blocked.missing}
          open
          onOpenChange={(open) => (open ? undefined : setBlocked(null))}
        />
      ) : null}
    </div>
  );
}

function BoardError({ error, retry }: { error: unknown; retry: () => void }) {
  const described = describeError(error);
  return (
    <div className="flex flex-1 items-center justify-center p-8">
      <ErrorState
        title={described.title}
        {...(described.detail ? { description: described.detail } : {})}
        {...(described.requestId ? { requestId: described.requestId } : {})}
        onRetry={retry}
      />
    </div>
  );
}

/** FR-04.4: deals with no activity inside their stage's window, oldest silence first. */
function StaleList({ stale }: { stale: UseQueryResult<StaleDeal[]> }) {
  const t = useT();
  const people = useDirectory();

  if (stale.isPending) {
    return (
      <div className="flex flex-col gap-2 p-6">
        {Array.from({ length: 5 }, (_, index) => (
          <Skeleton key={index} className="h-12" />
        ))}
      </div>
    );
  }
  if (stale.isError) return <BoardError error={stale.error} retry={() => void stale.refetch()} />;
  if ((stale.data ?? []).length === 0) {
    return (
      <div className="flex flex-1 items-center justify-center p-8">
        <EmptyState icon={Clock} title={t('deals.stale.emptyTitle')} description={t('deals.stale.emptyBody')} />
      </div>
    );
  }

  return (
    <ul className="flex flex-col p-6" aria-label={t('deals.view.stale')}>
      {stale.data!.map((deal) => (
        <li key={deal.id} className="flex items-center gap-3 border-b border-line py-3 last:border-b-0">
          <a href={`/deals/${deal.id}`} className="min-w-0 flex-1 truncate text-sm font-medium text-fg-link hover:underline">
            {deal.name}
          </a>
          <span className="tabular w-32 text-right text-sm text-fg">{money(deal.amountBase)}</span>
          <span className="w-40 truncate text-right text-sm text-fg-muted">{people.get(deal.ownerId)?.fullName}</span>
          <StaleBadge days={deal.daysSilent} />
        </li>
      ))}
    </ul>
  );
}
