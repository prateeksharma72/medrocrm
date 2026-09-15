import { Badge, Card, DataTable, Dialog, DialogContent, EmptyState, ErrorState, Input, Select, type ColumnDef } from '@medro/design-system';
import { useInfiniteQuery, useQuery } from '@tanstack/react-query';
import { getRouteApi } from '@tanstack/react-router';
import { ScrollText } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { describeError } from '../../../shared/api/client';
import { useDebounced } from '../../../shared/hooks/useDebounced';
import { useT } from '../../../shared/i18n/useT';
import { directoryQuery } from '../../leads/api';
import { auditQuery, type AuditEntry } from '../api';

const route = getRouteApi('/app/settings/audit');

const ACTIONS = ['create', 'update', 'delete', 'merge', 'convert', 'assign', 'login', 'export', 'import'] as const;

/** FR-14.1: the searchable, append-only audit log. Filters live in the URL. */
export function AuditPage() {
  const t = useT();
  const search = route.useSearch();
  const navigate = route.useNavigate();
  const people = useQuery(directoryQuery);
  const [objectType, setObjectType] = useState(search.objectType ?? '');
  const typed = useDebounced(objectType.trim(), 300);
  const [open, setOpen] = useState<AuditEntry | null>(null);

  useEffect(() => {
    if (typed !== (search.objectType ?? '')) {
      void navigate({ search: (previous) => ({ ...previous, objectType: typed || undefined }), replace: true });
    }
  }, [typed, navigate, search.objectType]);

  const list = useInfiniteQuery(auditQuery({ action: search.action, objectType: search.objectType, actorId: search.actor }));
  const rows = useMemo(() => list.data?.pages.flatMap((page) => page.items) ?? [], [list.data]);
  const nameOf = useMemo(() => {
    const names = new Map((people.data ?? []).map((person) => [person.id, person.fullName]));
    return (id: string | null) => (id ? (names.get(id) ?? id.slice(0, 8)) : t('settings.audit.system'));
  }, [people.data, t]);

  const columns = useMemo<ColumnDef<AuditEntry, unknown>[]>(
    () => [
      {
        id: 'at',
        header: t('settings.audit.col.at'),
        size: 190,
        enableSorting: false,
        cell: ({ row }) => <span className="tabular text-fg-secondary">{t.date(row.original.at, { dateStyle: 'medium', timeStyle: 'short' })}</span>,
      },
      { id: 'actor', header: t('settings.audit.col.actor'), size: 170, enableSorting: false, cell: ({ row }) => <span className="truncate">{nameOf(row.original.actorId)}</span> },
      {
        id: 'action',
        header: t('settings.audit.col.action'),
        size: 120,
        enableSorting: false,
        cell: ({ row }) => <Badge tone="neutral">{row.original.action}</Badge>,
      },
      {
        id: 'object',
        header: t('settings.audit.col.object'),
        size: 230,
        enableSorting: false,
        cell: ({ row }) => (
          <span className="truncate font-mono text-xs text-fg">
            {row.original.objectType}
            {row.original.objectId ? ` · ${row.original.objectId.slice(0, 8)}` : ''}
          </span>
        ),
      },
      {
        id: 'changes',
        header: t('settings.audit.col.changes'),
        size: 240,
        enableSorting: false,
        cell: ({ row }) => <span className="truncate text-fg-secondary">{Object.keys(row.original.after ?? {}).slice(0, 4).join(', ')}</span>,
      },
    ],
    [t, nameOf],
  );

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex flex-col gap-3 border-b border-line bg-surface px-6 py-4">
        <div>
          <h1 className="text-2xl font-semibold text-fg">{t('settings.audit.title')}</h1>
          <p className="mt-1 text-sm text-fg-muted">{t('settings.audit.help')}</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <div className="w-44">
            <Select
              value={search.action ?? 'all'}
              onValueChange={(value) => void navigate({ search: (previous) => ({ ...previous, action: value === 'all' ? undefined : value }), replace: true })}
              aria-label={t('settings.audit.action')}
              options={[{ value: 'all', label: t('settings.audit.allActions') }, ...ACTIONS.map((action) => ({ value: action, label: action }))]}
            />
          </div>
          <div className="w-48">
            <Input value={objectType} aria-label={t('settings.audit.objectType')} placeholder={t('settings.audit.objectTypePlaceholder')} onChange={(event) => setObjectType(event.target.value)} />
          </div>
          <div className="w-52">
            <Select
              value={search.actor ?? 'all'}
              onValueChange={(value) => void navigate({ search: (previous) => ({ ...previous, actor: value === 'all' ? undefined : value }), replace: true })}
              aria-label={t('settings.audit.actor')}
              options={[{ value: 'all', label: t('settings.audit.everyone') }, ...(people.data ?? []).map((person) => ({ value: person.id, label: person.fullName }))]}
            />
          </div>
        </div>
      </div>

      <div className="flex min-h-0 flex-1 flex-col p-6">
        <Card className="flex min-h-0 flex-1 flex-col overflow-hidden">
          {list.isError ? (
            <div className="p-6">
              <ErrorState title={describeError(list.error).title} onRetry={() => void list.refetch()} />
            </div>
          ) : (
            <DataTable
              className="min-h-[24rem]"
              ariaLabel={t('settings.audit.title')}
              data={rows}
              columns={columns}
              getRowId={(row) => row.id}
              loading={list.isPending}
              fetchingMore={list.isFetchingNextPage}
              onEndReached={() => {
                if (list.hasNextPage && !list.isFetchingNextPage) void list.fetchNextPage();
              }}
              onRowOpen={(row) => setOpen(row)}
              empty={<EmptyState icon={ScrollText} title={t('settings.audit.empty')} />}
            />
          )}
        </Card>
      </div>

      {open ? (
        <Dialog open onOpenChange={(next) => (next ? undefined : setOpen(null))}>
          <DialogContent
            size="lg"
            title={`${open.action} · ${open.objectType}`}
            description={`${t.date(open.at, { dateStyle: 'medium', timeStyle: 'medium' })} · ${nameOf(open.actorId)}${open.ip ? ` · ${t('settings.audit.ip', { ip: open.ip })}` : ''}`}
          >
            <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
              {(
                [
                  ['before', open.before],
                  ['after', open.after],
                ] as const
              ).map(([side, value]) => (
                <section key={side} aria-label={t(side === 'before' ? 'settings.audit.before' : 'settings.audit.after')} className="min-w-0">
                  <h3 className="mb-1 text-xs font-medium text-fg-secondary">{t(side === 'before' ? 'settings.audit.before' : 'settings.audit.after')}</h3>
                  <pre className="max-h-72 overflow-auto rounded-md bg-subtle p-3 font-mono text-xs text-fg">{value ? JSON.stringify(value, null, 2) : t('common.none')}</pre>
                </section>
              ))}
            </div>
          </DialogContent>
        </Dialog>
      ) : null}
    </div>
  );
}
