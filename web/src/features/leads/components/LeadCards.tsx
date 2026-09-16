import { Button, EmptyState, Skeleton, cn } from '@medro/design-system';
import { Inbox } from 'lucide-react';
import type { ReactNode } from 'react';
import { useT } from '../../../shared/i18n/useT';
import { leadName, type LeadListRow } from '../api';
import { LeadStatusPill, OwnerCell, ScoreBar, SlaPill } from './cells';

/**
 * The leads list at phone width (FR-15.1): one card per lead instead of a
 * horizontally scrolling grid. The same rows, the same statuses — a table with
 * eight columns on a 390px screen is a table nobody reads.
 */
export function LeadCards({
  rows,
  loading,
  hasMore,
  loadingMore,
  onLoadMore,
  onOpen,
  empty,
}: {
  rows: readonly LeadListRow[];
  loading: boolean;
  hasMore: boolean;
  loadingMore: boolean;
  onLoadMore: () => void;
  onOpen: (lead: LeadListRow) => void;
  empty?: ReactNode | undefined;
}) {
  const t = useT();

  if (loading) {
    return (
      <div className="flex flex-col gap-2 p-3">
        {Array.from({ length: 6 }, (_, index) => (
          <Skeleton key={index} className="h-24" />
        ))}
      </div>
    );
  }

  if (rows.length === 0) {
    return <div className="p-4">{empty ?? <EmptyState icon={Inbox} title={t('leads.empty.noneTitle')} />}</div>;
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-auto p-3">
      <ul aria-label={t('leads.title')} className="flex flex-col gap-2">
        {rows.map((lead) => (
          <li key={lead.id}>
            <button
              type="button"
              onClick={() => onOpen(lead)}
              className={cn(
                'flex w-full flex-col gap-2 rounded-lg border border-line bg-surface p-3 text-left',
                'transition-colors duration-fast hover:bg-hover',
              )}
            >
              <span className="flex items-start justify-between gap-2">
                <span className="min-w-0">
                  <span className="block truncate text-sm font-medium text-fg">{leadName(lead)}</span>
                  <span className="block truncate text-xs text-fg-secondary">{lead.company ?? t('common.none')}</span>
                </span>
                <LeadStatusPill status={lead.status} />
              </span>
              <span className="flex flex-wrap items-center justify-between gap-2">
                <ScoreBar score={lead.score} />
                <SlaPill lead={lead} />
              </span>
              <span className="flex items-center justify-between gap-2 text-xs text-fg-secondary">
                <OwnerCell ownerId={lead.ownerId} />
                <span className="tabular">{t.relative(lead.createdAt)}</span>
              </span>
            </button>
          </li>
        ))}
      </ul>
      {hasMore ? (
        <div className="flex justify-center py-3">
          <Button loading={loadingMore} onClick={onLoadMore}>
            {t('leads.loadMore')}
          </Button>
        </div>
      ) : null}
    </div>
  );
}
