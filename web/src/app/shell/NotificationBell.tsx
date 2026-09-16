import { Button, EmptyState, Popover, PopoverContent, PopoverTrigger, Skeleton, useToast } from '@medro/design-system';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link as RouterLink } from '@tanstack/react-router';
import { Bell, BellOff } from 'lucide-react';
import { useEffect, useState } from 'react';
import {
  groupByDay,
  notificationKeys,
  notificationListQuery,
  unreadQuery,
  useMarkRead,
  type NotificationItem,
} from '../../features/notifications/api';
import { NotificationRow } from '../../features/notifications/components/NotificationRow';
import { subscribe } from '../../shared/api/sse';
import { useT } from '../../shared/i18n/useT';

/** FR-13.1: unread count live over SSE, and the most recent notifications. */
export function NotificationBell() {
  const t = useT();
  const toast = useToast();
  const queryClient = useQueryClient();
  const [open, setOpen] = useState(false);
  const unread = useQuery(unreadQuery).data ?? 0;
  const recent = useQuery({ ...notificationListQuery(), enabled: open });
  const markRead = useMarkRead();

  useEffect(
    () =>
      subscribe<NotificationItem & { channel?: string }>('/api/v1/notifications/stream', {
        onMessage: (item, event) => {
          if (event === 'ready' || !item.id) return;
          void queryClient.invalidateQueries({ queryKey: notificationKeys.all });
          if (item.urgent) toast({ title: item.title, ...(item.body ? { description: item.body } : {}), tone: 'warning' });
        },
        // The stream has no replay: anything published while disconnected is refetched.
        onReconnect: () => void queryClient.invalidateQueries({ queryKey: notificationKeys.all }),
      }),
    [queryClient, toast],
  );

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button
          type="button"
          aria-label={t('notifications.open', { count: unread })}
          className="glass-1 relative flex size-control items-center justify-center rounded-full text-fg-secondary transition-colors duration-fast hover:bg-surface/75 hover:text-fg"
        >
          <Bell className="size-4" strokeWidth={1.75} aria-hidden />
          {unread > 0 ? (
            <span className="tabular absolute -right-0.5 -top-0.5 flex min-w-[1.125rem] items-center justify-center rounded-full bg-danger px-1 py-0.5 text-[0.625rem] font-semibold leading-none text-action-on ring-2 ring-surface" aria-hidden>
              {unread > 99 ? '99+' : unread}
            </span>
          ) : null}
        </button>
      </PopoverTrigger>
      <PopoverContent align="end" className="w-96 p-0">
        <div className="flex h-11 items-center justify-between border-b border-line px-3">
          <h2 className="text-sm font-semibold">{t('notifications.title')}</h2>
          <Button size="sm" variant="ghost" disabled={unread === 0} onClick={() => markRead.mutate({ all: true })}>
            {t('notifications.markAllRead')}
          </Button>
        </div>
        <div className="max-h-[28rem] overflow-y-auto">
          {recent.isPending ? (
            <div className="flex flex-col gap-3 p-3">
              {Array.from({ length: 4 }, (_, i) => (
                <div key={i} className="flex flex-col gap-1.5">
                  <Skeleton className="h-3 w-3/4" />
                  <Skeleton className="h-3 w-1/2" />
                </div>
              ))}
            </div>
          ) : (recent.data?.items.length ?? 0) === 0 ? (
            <EmptyState icon={BellOff} title={t('notifications.empty.title')} description={t('notifications.empty.description')} />
          ) : (
            groupByDay(recent.data?.items ?? []).map(([group, items]) => (
              <section key={group} aria-label={group}>
                <h3 className="glass-sticky sticky top-0 px-3 pb-1 pt-2 text-xs font-medium text-fg-secondary">
                  {group === 'today' ? t('notifications.today') : group === 'yesterday' ? t('notifications.yesterday') : t.date(items[0]!.createdAt, { day: 'numeric', month: 'short' })}
                </h3>
                <ul>
                  {items.map((item) => (
                    <li key={item.id}>
                      <NotificationRow item={item} compact onOpen={() => setOpen(false)} />
                    </li>
                  ))}
                </ul>
              </section>
            ))
          )}
        </div>
        <div className="flex h-10 items-center justify-center border-t border-line">
          <RouterLink to="/notifications" search={{}} onClick={() => setOpen(false)} className="text-sm font-medium text-fg-link hover:underline">
            {t('notifications.viewAll')}
          </RouterLink>
        </div>
      </PopoverContent>
    </Popover>
  );
}
