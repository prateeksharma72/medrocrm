import { Badge, Button, Card, EmptyState, useToast } from '@medro/design-system';
import { queryOptions, useMutation, useQueryClient, useSuspenseQuery } from '@tanstack/react-query';
import { Laptop, MonitorSmartphone } from 'lucide-react';
import { api } from '../../shared/api/client';
import { useT } from '../../shared/i18n/useT';

/** FR-01.5: the device list with remote sign-out. */
export interface Session {
  readonly id: string;
  readonly deviceLabel: string | null;
  readonly userAgent: string | null;
  readonly ip: string | null;
  readonly createdAt: string;
  readonly lastSeenAt: string;
  readonly idleExpiresAt: string;
  readonly absoluteExpiresAt: string;
  readonly current: boolean;
}

export const sessionsQuery = queryOptions({
  queryKey: ['auth', 'sessions'],
  queryFn: async () => (await api.get('/api/v1/auth/sessions')) as Session[],
});

export function SessionsPage() {
  const t = useT();
  const toast = useToast();
  const queryClient = useQueryClient();
  const { data: sessions } = useSuspenseQuery(sessionsQuery);

  const revoke = useMutation({
    mutationFn: ({ id }: { id: string; device: string }) => api.delete('/api/v1/auth/sessions/{id}', { path: { id } }),
    // Optimistic: the row disappears at once and comes back if the server refuses.
    onMutate: async ({ id }) => {
      await queryClient.cancelQueries(sessionsQuery);
      const previous = queryClient.getQueryData(sessionsQuery.queryKey);
      queryClient.setQueryData(sessionsQuery.queryKey, (current) => current?.filter((session) => session.id !== id));
      return { previous };
    },
    onError: (_error, _variables, context) => {
      if (context?.previous) queryClient.setQueryData(sessionsQuery.queryKey, context.previous);
    },
    // The label travels with the mutation: by now the optimistic update has removed the row.
    onSuccess: (_data, { device }) => toast({ title: t('sessions.revoked', { device }), tone: 'success' }),
    onSettled: () => queryClient.invalidateQueries(sessionsQuery),
    meta: { errorTitle: t('sessions.revokeFailed') },
  });

  return (
    <div className="mx-auto flex w-full max-w-3xl flex-col gap-4 px-6 pb-6 pt-4">
      <div>
        <h1 className="text-3xl font-semibold tracking-tight text-fg">{t('sessions.title')}</h1>
        <p className="mt-1 text-sm text-fg-muted">{t('sessions.description')}</p>
      </div>
      <Card>
        {sessions.length === 0 ? (
          <EmptyState icon={Laptop} title={t('sessions.title')} />
        ) : (
          <ul className="divide-y divide-line" aria-label={t('sessions.title')}>
            {sessions.map((session) => (
              <li key={session.id} className="flex items-center gap-3 px-4 py-3">
                <span className="flex size-9 items-center justify-center rounded-md bg-subtle text-fg-muted">
                  <MonitorSmartphone className="size-4" aria-hidden />
                </span>
                <div className="min-w-0 flex-1">
                  <p className="flex items-center gap-2 text-base font-medium text-fg">
                    {session.deviceLabel ?? t('sessions.unknownDevice')}
                    {session.current ? <Badge tone="success">{t('sessions.current')}</Badge> : null}
                  </p>
                  <p className="tabular truncate text-sm text-fg-muted">
                    {[session.ip, t('sessions.lastActive', { when: t.relative(session.lastSeenAt) }), t('sessions.signedIn', { when: t.relative(session.createdAt) })]
                      .filter(Boolean)
                      .join(' · ')}
                  </p>
                </div>
                {session.current ? null : (
                  <Button size="sm" onClick={() => revoke.mutate({ id: session.id, device: session.deviceLabel ?? t('sessions.unknownDevice') })} disabled={revoke.isPending && revoke.variables?.id === session.id}>
                    {t('sessions.revoke')}
                  </Button>
                )}
              </li>
            ))}
          </ul>
        )}
      </Card>
    </div>
  );
}
