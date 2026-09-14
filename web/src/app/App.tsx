import { ToastProvider, TooltipProvider, useToast } from '@medro/design-system';
import { MutationCache, QueryCache, QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { RouterProvider } from '@tanstack/react-router';
import { useEffect, useState } from 'react';
import { IntlProvider } from 'react-intl';
import { ApiError, describeError } from '../shared/api/client';
import { onSessionEnded } from '../shared/api/transport';
import { en } from '../shared/i18n/messages';
import { reportError } from '../shared/telemetry';
import { useApplyPreferences } from '../shared/ui/preferences';
import { createAppRouter } from './router';

declare module '@tanstack/react-query' {
  interface Register {
    queryMeta: { silent?: boolean };
    mutationMeta: { silent?: boolean; errorTitle?: string };
  }
}

function makeQueryClient(toast: ReturnType<typeof useToast>): QueryClient {
  return new QueryClient({
    queryCache: new QueryCache({
      onError: (error, query) => {
        reportError(error);
        // Screens render their own ErrorState; a toast only for background refetch failures.
        if (query.meta?.silent || query.state.data === undefined) return;
        const described = describeError(error);
        toast({ title: described.title, ...(described.detail ? { description: described.detail } : {}), tone: 'danger' });
      },
    }),
    mutationCache: new MutationCache({
      onError: (error, _variables, _context, mutation) => {
        reportError(error);
        if (mutation.meta?.silent) return;
        const described = describeError(error);
        toast({
          title: mutation.meta?.errorTitle ?? described.title,
          description: [described.detail, described.requestId ? `Ref ${described.requestId}` : null].filter(Boolean).join(' · ') || undefined,
          tone: 'danger',
        });
      },
    }),
    defaultOptions: {
      queries: {
        staleTime: 30_000,
        refetchOnWindowFocus: true,
        // Client errors are answers, not blips: only 5xx and network failures retry.
        retry: (count, error) => !(error instanceof ApiError && error.status < 500) && count < 2,
      },
    },
  });
}

function Routed() {
  const toast = useToast();
  const [queryClient] = useState(() => makeQueryClient(toast));
  const [router] = useState(() => createAppRouter(queryClient));
  useApplyPreferences();

  useEffect(() => {
    onSessionEnded(() => {
      queryClient.clear();
      const next = window.location.pathname + window.location.search;
      void router.navigate({ to: '/login', search: { next: next === '/login' ? undefined : next, reason: 'expired' } });
    });
  }, [queryClient, router]);

  return (
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>
  );
}

export function App() {
  return (
    <IntlProvider locale="en-IN" defaultLocale="en-IN" messages={en}>
      <TooltipProvider delayDuration={300}>
        <ToastProvider>
          <Routed />
        </ToastProvider>
      </TooltipProvider>
    </IntlProvider>
  );
}
