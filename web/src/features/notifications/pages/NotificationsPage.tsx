import { Badge, Button, Card, EmptyState, ErrorState, Skeleton, cn } from '@medro/design-system';
import { useQuery } from '@tanstack/react-query';
import { Link as RouterLink, getRouteApi } from '@tanstack/react-router';
import { BellOff, Settings2 } from 'lucide-react';
import { describeError } from '../../../shared/api/client';
import { useT } from '../../../shared/i18n/useT';
import { groupByDay, notificationListQuery, unreadQuery, useMarkRead } from '../api';
import { NotificationRow } from '../components/NotificationRow';

const route = getRouteApi('/app/notifications');

/** FR-13.1: the full notification centre — everything the bell shows, with an unread filter in the URL. */
export function NotificationsPage() {
  const t = useT();
  const search = route.useSearch();
  const navigate = route.useNavigate();
  const unreadOnly = search.show === 'unread';
  const list = useQuery(notificationListQuery({ unreadOnly, limit: 200 }));
  const unread = useQuery(unreadQuery).data ?? 0;
  const markRead = useMarkRead();

  const filters: ReadonlyArray<['all' | 'unread', string]> = [
    ['all', t('notifications.all')],
    ['unread', t('notifications.unreadOnly')],
  ];

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-line bg-surface px-6 py-4">
        <div className="flex items-center gap-3">
          <h1 className="text-xl font-semibold text-fg">{t('notifications.title')}</h1>
          {unread > 0 ? <Badge tone="info">{t('notifications.unreadCount', { count: unread })}</Badge> : null}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <div role="group" aria-label={t('notifications.show')} className="flex gap-0.5 rounded-md border border-line p-0.5">
            {filters.map(([key, label]) => {
              const active = (key === 'unread') === unreadOnly;
              return (
                <button
                  key={key}
                  type="button"
                  aria-pressed={active}
                  onClick={() => void navigate({ search: key === 'unread' ? { show: 'unread' } : {}, replace: true })}
                  className={cn(
                    'h-8 rounded-md px-3 text-sm font-medium transition-colors duration-fast',
                    active ? 'bg-selected text-fg-link' : 'text-fg-secondary hover:bg-hover hover:text-fg',
                  )}
                >
                  {label}
                </button>
              );
            })}
          </div>
          <Button disabled={unread === 0} onClick={() => markRead.mutate({ all: true })}>
            {t('notifications.markAllRead')}
          </Button>
          <RouterLink
            to="/settings/notifications"
            className="flex h-control items-center gap-1.5 rounded-md px-3 text-sm font-medium text-fg-secondary transition-colors duration-fast hover:bg-hover hover:text-fg"
          >
            <Settings2 className="size-4" aria-hidden />
            {t('notifications.preferences.link')}
          </RouterLink>
        </div>
      </div>

      <div className="min-h-0 flex-1 overflow-auto p-6">
        <Card className="mx-auto max-w-3xl overflow-hidden">
          {list.isPending ? (
            <div className="flex flex-col gap-4 p-4">
              {Array.from({ length: 5 }, (_, index) => (
                <div key={index} className="flex flex-col gap-1.5">
                  <Skeleton className="h-3 w-3/4" />
                  <Skeleton className="h-3 w-1/2" />
                </div>
              ))}
            </div>
          ) : list.isError ? (
            <div className="p-6">
              <ErrorState title={describeError(list.error).title} onRetry={() => void list.refetch()} />
            </div>
          ) : list.data.items.length === 0 ? (
            <EmptyState
              icon={BellOff}
              title={unreadOnly ? t('notifications.empty.unread') : t('notifications.empty.title')}
              description={t('notifications.empty.description')}
            />
          ) : (
            groupByDay(list.data.items).map(([group, items]) => {
              const heading =
                group === 'today' ? t('notifications.today') : group === 'yesterday' ? t('notifications.yesterday') : t.date(items[0]!.createdAt, { dateStyle: 'medium' });
              return (
                <section key={group} aria-label={heading}>
                  <h2 className="border-b border-line bg-subtle px-4 py-1.5 text-xs font-medium text-fg-secondary">{heading}</h2>
                  <ul aria-label={heading}>
                    {items.map((item) => (
                      <li key={item.id} className="border-b border-line last:border-b-0">
                        <NotificationRow item={item} />
                      </li>
                    ))}
                  </ul>
                </section>
              );
            })
          )}
        </Card>
      </div>
    </div>
  );
}
