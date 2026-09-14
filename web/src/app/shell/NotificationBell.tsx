import { Button, EmptyState, Popover, PopoverContent, PopoverTrigger, Skeleton, cn, useToast } from '@medro/design-system';
import { queryOptions, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Bell, BellOff } from 'lucide-react';
import { useEffect, useState } from 'react';
import { api } from '../../shared/api/client';
import { subscribe } from '../../shared/api/sse';
import { useT } from '../../shared/i18n/useT';

/** FR-13.1: unread count live over SSE, and the notification centre. */
export interface NotificationItem {
  readonly id: string;
  readonly eventType: string;
  readonly title: string;
  readonly body: string | null;
  readonly relatedType: string | null;
  readonly relatedId: string | null;
  readonly urgent: boolean;
  readonly readAt: string | null;
  readonly createdAt: string;
}

export const unreadQuery = queryOptions({
  queryKey: ['notifications', 'unread-count'],
  queryFn: async () => ((await api.get('/api/v1/notifications/unread-count')) as { unread: number }).unread,
  meta: { silent: true },
});

export const recentNotificationsQuery = queryOptions({
  queryKey: ['notifications', 'recent'],
  queryFn: async () => (await api.get('/api/v1/notifications', { query: { limit: 30 } })) as { items: NotificationItem[]; unreadCount: number },
});

function dayGroup(iso: string): 'today' | 'yesterday' | string {
  const date = new Date(iso);
  const today = new Date();
  const yesterday = new Date(Date.now() - 86_400_000);
  if (date.toDateString() === today.toDateString()) return 'today';
  if (date.toDateString() === yesterday.toDateString()) return 'yesterday';
  return date.toDateString();
}

export function NotificationBell() {
  const t = useT();
  const toast = useToast();
  const queryClient = useQueryClient();
  const [open, setOpen] = useState(false);
  const unread = useQuery(unreadQuery).data ?? 0;
  const recent = useQuery({ ...recentNotificationsQuery, enabled: open });

  useEffect(
    () =>
      subscribe<NotificationItem & { channel?: string }>('/api/v1/notifications/stream', {
        onMessage: (item, event) => {
          if (event === 'ready' || !item.id) return;
          void queryClient.invalidateQueries({ queryKey: ['notifications'] });
          if (item.urgent) toast({ title: item.title, ...(item.body ? { description: item.body } : {}), tone: 'warning' });
        },
        // The stream has no replay: anything published while disconnected is refetched.
        onReconnect: () => void queryClient.invalidateQueries({ queryKey: ['notifications'] }),
      }),
    [queryClient, toast],
  );

  const markRead = useMutation({
    mutationFn: (body: { ids?: string[]; all?: boolean }) => api.post('/api/v1/notifications/read', { body }),
    onMutate: async (body) => {
      await queryClient.cancelQueries({ queryKey: ['notifications'] });
      const previousCount = queryClient.getQueryData(unreadQuery.queryKey);
      const previousList = queryClient.getQueryData(recentNotificationsQuery.queryKey);
      const now = new Date().toISOString();
      queryClient.setQueryData(unreadQuery.queryKey, (count) => (body.all ? 0 : Math.max(0, (count ?? 0) - (body.ids?.length ?? 0))));
      queryClient.setQueryData(recentNotificationsQuery.queryKey, (list) =>
        list ? { ...list, items: list.items.map((item) => (body.all || body.ids?.includes(item.id) ? { ...item, readAt: item.readAt ?? now } : item)) } : list,
      );
      return { previousCount, previousList };
    },
    onError: (_error, _body, context) => {
      queryClient.setQueryData(unreadQuery.queryKey, context?.previousCount);
      queryClient.setQueryData(recentNotificationsQuery.queryKey, context?.previousList);
    },
    onSettled: () => queryClient.invalidateQueries({ queryKey: ['notifications'] }),
  });

  const groups = new Map<string, NotificationItem[]>();
  for (const item of recent.data?.items ?? []) {
    const key = dayGroup(item.createdAt);
    groups.set(key, [...(groups.get(key) ?? []), item]);
  }

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button
          type="button"
          aria-label={t('notifications.open', { count: unread })}
          className="relative flex size-8 items-center justify-center rounded-md text-fg-secondary transition-colors duration-fast hover:bg-hover hover:text-fg"
        >
          <Bell className="size-4" strokeWidth={1.75} aria-hidden />
          {unread > 0 ? (
            <span className="tabular absolute -right-0.5 -top-0.5 flex h-4 min-w-4 items-center justify-center rounded-full bg-danger px-1 text-xs font-semibold leading-none text-action-on" aria-hidden>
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
            [...groups.entries()].map(([group, items]) => (
              <section key={group} aria-label={group}>
                <h3 className="sticky top-0 bg-surface px-3 pb-1 pt-2 text-xs font-medium text-fg-muted">
                  {group === 'today' ? t('notifications.today') : group === 'yesterday' ? t('notifications.yesterday') : t.date(items[0]!.createdAt, { day: 'numeric', month: 'short' })}
                </h3>
                <ul>
                  {items.map((item) => (
                    <li key={item.id}>
                      <button
                        type="button"
                        onClick={() => {
                          if (!item.readAt) markRead.mutate({ ids: [item.id] });
                        }}
                        className={cn('flex w-full items-start gap-2 px-3 py-2 text-left transition-colors duration-fast hover:bg-hover', !item.readAt && 'bg-selected')}
                      >
                        <span aria-hidden className={cn('mt-1.5 size-1.5 shrink-0 rounded-full', item.readAt ? 'bg-transparent' : item.urgent ? 'bg-danger' : 'bg-brand-500')} />
                        <span className="min-w-0 flex-1">
                          <span className="block text-sm font-medium text-fg">{item.title}</span>
                          {item.body ? <span className="line-clamp-2 block text-sm text-fg-muted">{item.body}</span> : null}
                          <span className="tabular mt-0.5 block text-xs text-fg-muted">{t.relative(item.createdAt)}</span>
                        </span>
                      </button>
                    </li>
                  ))}
                </ul>
              </section>
            ))
          )}
        </div>
      </PopoverContent>
    </Popover>
  );
}
