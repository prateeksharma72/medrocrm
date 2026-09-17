import { Badge, Button, Card, CardHeader, DataTable, Dialog, DialogContent, EmptyState, ErrorState, FormField, Select, Textarea, type ColumnDef } from '@medro/design-system';
import { useInfiniteQuery, useQuery } from '@tanstack/react-query';
import { getRouteApi } from '@tanstack/react-router';
import { FileText } from 'lucide-react';
import { useMemo, useState } from 'react';
import { describeError } from '../../../shared/api/client';
import { useCan } from '../../../shared/auth/me';
import type { MessageKey } from '../../../shared/i18n/messages';
import { useT } from '../../../shared/i18n/useT';
import { money } from '../../deals/api';
import { OwnerCell } from '../../leads/components/cells';
import { approvalReasonText, pendingApprovalsQuery, quoteListQuery, type PendingApproval, type Quote, type QuoteStatus } from '../api';
import { useDecideApproval } from '../mutations';

const route = getRouteApi('/app/quotes');

export const QUOTE_STATUS_LABEL: Record<QuoteStatus, MessageKey> = {
  draft: 'quotes.status.draft',
  pending_approval: 'quotes.status.pendingApproval',
  approved: 'quotes.status.approved',
  rejected: 'quotes.status.rejected',
  sent: 'quotes.status.sent',
  accepted: 'quotes.status.accepted',
  declined: 'quotes.status.declined',
  expired: 'quotes.status.expired',
};

export const QUOTE_STATUS_TONE: Record<QuoteStatus, 'neutral' | 'info' | 'success' | 'warning' | 'danger'> = {
  draft: 'neutral',
  pending_approval: 'warning',
  approved: 'success',
  rejected: 'danger',
  sent: 'info',
  accepted: 'success',
  declined: 'danger',
  expired: 'neutral',
};

/** FR-07: every quote the user may see, and the approvals waiting on them. */
export function QuotesPage() {
  const t = useT();
  const can = useCan();
  const search = route.useSearch();
  const navigate = route.useNavigate();
  const list = useInfiniteQuery(quoteListQuery({ status: search.status }));
  const rows = useMemo(() => list.data?.pages.flatMap((page) => page.items) ?? [], [list.data]);

  const columns = useMemo<ColumnDef<Quote, unknown>[]>(
    () => [
      { id: 'number', header: t('quotes.col.number'), size: 160, enableSorting: false, cell: ({ row }) => <span className="tabular text-sm text-fg">{row.original.number}</span> },
      { id: 'version', header: t('quotes.col.version'), size: 90, enableSorting: false, meta: { numeric: true }, cell: ({ row }) => <span className="tabular">v{row.original.version}</span> },
      {
        id: 'status',
        header: t('quotes.col.status'),
        size: 150,
        enableSorting: false,
        cell: ({ row }) => <Badge tone={QUOTE_STATUS_TONE[row.original.status]}>{t(QUOTE_STATUS_LABEL[row.original.status])}</Badge>,
      },
      {
        id: 'total',
        header: t('quotes.col.total'),
        size: 150,
        enableSorting: false,
        meta: { numeric: true },
        cell: ({ row }) => <span className="tabular">{money(row.original.totalAmount, row.original.currency)}</span>,
      },
      {
        id: 'valid',
        header: t('quotes.col.validUntil'),
        size: 140,
        enableSorting: false,
        meta: { numeric: true },
        cell: ({ row }) => <span className="tabular text-fg-secondary">{row.original.validUntil ? t.date(row.original.validUntil, { dateStyle: 'medium' }) : t('common.none')}</span>,
      },
      { id: 'owner', header: t('quotes.col.owner'), size: 170, enableSorting: false, cell: ({ row }) => <OwnerCell ownerId={row.original.ownerId} /> },
      {
        id: 'created',
        header: t('leads.col.created'),
        size: 120,
        enableSorting: false,
        meta: { numeric: true },
        cell: ({ row }) => <span className="text-fg-muted">{t.relative(row.original.createdAt)}</span>,
      },
    ],
    [t],
  );

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex flex-wrap items-center justify-between gap-3 px-6 pb-2 pt-4">
        <h1 className="text-3xl font-semibold tracking-tight text-fg">{t('quotes.title')}</h1>
        <div className="w-48">
          <Select
            value={search.status ?? 'all'}
            onValueChange={(value) => void navigate({ search: { status: value === 'all' ? undefined : (value as QuoteStatus) }, replace: true })}
            aria-label={t('quotes.col.status')}
            options={[
              { value: 'all', label: t('quotes.allStatuses') },
              ...(Object.keys(QUOTE_STATUS_LABEL) as QuoteStatus[]).map((status) => ({ value: status, label: t(QUOTE_STATUS_LABEL[status]) })),
            ]}
          />
        </div>
      </div>

      <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-auto p-6">
        {can('quote.approve') ? <ApprovalsQueue /> : null}

        <Card className="flex min-h-0 flex-1 flex-col">
          <CardHeader title={t('quotes.all')} />
          <div className="min-h-0 flex-1">
            {list.isError ? (
              <div className="p-6">
                <ErrorState title={describeError(list.error).title} onRetry={() => void list.refetch()} />
              </div>
            ) : (
              <DataTable
                className="min-h-[24rem]"
                ariaLabel={t('quotes.title')}
                data={rows}
                columns={columns}
                getRowId={(row) => row.id}
                loading={list.isPending}
                fetchingMore={list.isFetchingNextPage}
                onEndReached={() => {
                  if (list.hasNextPage && !list.isFetchingNextPage) void list.fetchNextPage();
                }}
                onRowOpen={(row) => void navigate({ to: '/quotes/$quoteId', params: { quoteId: row.id } })}
                empty={<EmptyState icon={FileText} title={t('quotes.empty.title')} description={t('quotes.empty.body')} />}
              />
            )}
          </div>
        </Card>
      </div>
    </div>
  );
}

/** FR-07.4: what is waiting on this approver, with the reason the rule fired. */
function ApprovalsQueue() {
  const t = useT();
  const approvals = useQuery(pendingApprovalsQuery);
  const [deciding, setDeciding] = useState<{ approval: PendingApproval; decision: 'approve' | 'reject' } | null>(null);

  if (approvals.isPending || (approvals.data ?? []).length === 0) return null;

  return (
    <Card>
      <CardHeader title={t('quotes.approvals.title')} description={t('quotes.approvals.help')} />
      <ul className="flex flex-col px-4 pb-4" aria-label={t('quotes.approvals.title')}>
        {approvals.data!.map((approval) => (
          <li key={approval.approvalId} className="flex flex-wrap items-center gap-3 rounded-lg px-2 py-2 transition-colors duration-fast hover:bg-hover">
            <span aria-hidden className="surface-flat flex size-9 shrink-0 items-center justify-center rounded-lg text-fg-secondary">
              <FileText className="size-4" />
            </span>
            <span className="tabular min-w-0 flex-1 truncate tabular text-sm text-fg">
              {approval.number} v{approval.version}
            </span>
            {approval.totalAmount !== undefined ? (
              <span className="tabular w-32 text-right text-sm text-fg">{money(approval.totalAmount, approval.currency ?? 'INR')}</span>
            ) : null}
            {approvalReasonText(approval.reason ?? null) ? (
              <Badge tone="neutral">{approvalReasonText(approval.reason ?? null)}</Badge>
            ) : null}
            <span className="flex gap-2">
              <Button size="sm" onClick={() => setDeciding({ approval, decision: 'reject' })}>
                {t('quotes.reject')}
              </Button>
              <Button size="sm" variant="primary" onClick={() => setDeciding({ approval, decision: 'approve' })}>
                {t('quotes.approve')}
              </Button>
            </span>
          </li>
        ))}
      </ul>
      {deciding ? <DecisionDialog approval={deciding.approval} decision={deciding.decision} onClose={() => setDeciding(null)} /> : null}
    </Card>
  );
}

export function DecisionDialog({ approval, decision, onClose }: { approval: { quoteId: string; number: string }; decision: 'approve' | 'reject'; onClose: () => void }) {
  const t = useT();
  const decide = useDecideApproval();
  const [comment, setComment] = useState('');

  return (
    <Dialog open onOpenChange={(open) => (open ? undefined : onClose())}>
      <DialogContent
        size="sm"
        title={decision === 'approve' ? t('quotes.approveTitle') : t('quotes.rejectTitle')}
        description={approval.number}
        footer={
          <>
            <Button onClick={onClose}>{t('common.cancel')}</Button>
            <Button
              variant={decision === 'approve' ? 'primary' : 'danger'}
              disabled={decision === 'reject' && comment.trim() === ''}
              loading={decide.isPending}
              onClick={() => decide.mutate({ id: approval.quoteId, decision, comment: comment.trim() || null }, { onSuccess: onClose })}
            >
              {decision === 'approve' ? t('quotes.approve') : t('quotes.reject')}
            </Button>
          </>
        }
      >
        <FormField
          label={t('quotes.comment')}
          required={decision === 'reject'}
          help={decision === 'reject' ? t('quotes.rejectHelp') : undefined}
        >
          <Textarea rows={3} value={comment} onChange={(event) => setComment(event.target.value)} />
        </FormField>
      </DialogContent>
    </Dialog>
  );
}
