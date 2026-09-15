import { queryOptions, useMutation, useQueryClient } from '@tanstack/react-query';
import { api } from '../../shared/api/client';

/** The notification centre and per-channel preferences (FR-13.1). */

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

export interface NotificationList {
  readonly items: NotificationItem[];
  readonly unreadCount: number;
}

/** Push is the cut PWA and Slack has no implementation, so only these two are offered. */
export const OFFERED_CHANNELS = ['in_app', 'email'] as const;
export type OfferedChannel = (typeof OFFERED_CHANNELS)[number];

export interface NotificationPreference {
  readonly eventType: string;
  readonly label: string;
  readonly urgent: boolean;
  readonly channels: Record<OfferedChannel | 'push' | 'slack', boolean>;
}

export const notificationKeys = {
  all: ['notifications'] as const,
  unread: ['notifications', 'unread-count'] as const,
  lists: ['notifications', 'list'] as const,
  list: (unreadOnly: boolean, limit: number) => ['notifications', 'list', { unreadOnly, limit }] as const,
  // Not under 'notifications': a live notification refetches the lists, not the preferences.
  preferences: ['notification-preferences'] as const,
};

export const unreadQuery = queryOptions({
  queryKey: notificationKeys.unread,
  queryFn: async () => ((await api.get('/api/v1/notifications/unread-count')) as { unread: number }).unread,
  meta: { silent: true },
});

export const notificationListQuery = ({ unreadOnly = false, limit = 30 }: { unreadOnly?: boolean; limit?: number } = {}) =>
  queryOptions({
    queryKey: notificationKeys.list(unreadOnly, limit),
    queryFn: async () =>
      (await api.get('/api/v1/notifications', { query: { limit, ...(unreadOnly ? { unread: 'true' } : {}) } })) as NotificationList,
  });

export const preferencesQuery = queryOptions({
  queryKey: notificationKeys.preferences,
  queryFn: async () => (await api.get('/api/v1/notifications/preferences')) as NotificationPreference[],
});

/** Where a notification points. Null when it names nothing the app has a page for. */
export function relatedHref(type: string | null, id: string | null): string | null {
  if (!type || !id) return null;
  switch (type) {
    case 'lead':
      return `/leads/${id}`;
    case 'opportunity':
    case 'deal':
      return `/deals/${id}`;
    case 'account':
      return `/accounts/${id}`;
    case 'contact':
      return `/contacts/${id}`;
    case 'quote':
      return `/quotes/${id}`;
    case 'task':
      return '/tasks';
    default:
      return null;
  }
}

export function dayGroup(iso: string, now = new Date()): 'today' | 'yesterday' | string {
  const date = new Date(iso);
  const yesterday = new Date(now.getTime() - 86_400_000);
  if (date.toDateString() === now.toDateString()) return 'today';
  if (date.toDateString() === yesterday.toDateString()) return 'yesterday';
  return date.toDateString();
}

export function groupByDay(items: readonly NotificationItem[]): Array<[string, NotificationItem[]]> {
  const groups = new Map<string, NotificationItem[]>();
  for (const item of items) {
    const key = dayGroup(item.createdAt);
    groups.set(key, [...(groups.get(key) ?? []), item]);
  }
  return [...groups.entries()];
}

/** Marks read optimistically in the badge and every cached list; the server's answer settles it. */
export function useMarkRead() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (body: { ids?: string[]; all?: boolean }) => api.post('/api/v1/notifications/read', { body }),
    onMutate: async (body) => {
      await queryClient.cancelQueries({ queryKey: notificationKeys.all });
      const previousCount = queryClient.getQueryData(unreadQuery.queryKey);
      const previousLists = queryClient.getQueriesData<NotificationList>({ queryKey: notificationKeys.lists });
      const now = new Date().toISOString();
      queryClient.setQueryData(unreadQuery.queryKey, (count) => (body.all ? 0 : Math.max(0, (count ?? 0) - (body.ids?.length ?? 0))));
      queryClient.setQueriesData<NotificationList>({ queryKey: notificationKeys.lists }, (list) =>
        list ? { ...list, items: list.items.map((item) => (body.all || body.ids?.includes(item.id) ? { ...item, readAt: item.readAt ?? now } : item)) } : list,
      );
      return { previousCount, previousLists };
    },
    onError: (_error, _body, context) => {
      queryClient.setQueryData(unreadQuery.queryKey, context?.previousCount);
      for (const [key, data] of context?.previousLists ?? []) queryClient.setQueryData(key, data);
    },
    onSettled: () => queryClient.invalidateQueries({ queryKey: notificationKeys.all }),
  });
}

export function useSetPreference() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: { eventType: string; channel: OfferedChannel; enabled: boolean }) =>
      api.post('/api/v1/notifications/preferences', { body: input }),
    onMutate: async (input) => {
      await queryClient.cancelQueries({ queryKey: notificationKeys.preferences });
      const previous = queryClient.getQueryData(preferencesQuery.queryKey);
      queryClient.setQueryData(preferencesQuery.queryKey, (list) =>
        list?.map((pref) => (pref.eventType === input.eventType ? { ...pref, channels: { ...pref.channels, [input.channel]: input.enabled } } : pref)),
      );
      return { previous };
    },
    onError: (_error, _input, context) => queryClient.setQueryData(preferencesQuery.queryKey, context?.previous),
    onSettled: () => queryClient.invalidateQueries({ queryKey: notificationKeys.preferences }),
  });
}
