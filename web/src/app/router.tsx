import type { QueryClient } from '@tanstack/react-query';
import { createRootRouteWithContext, createRoute, createRouter, Outlet, redirect } from '@tanstack/react-router';
import { z } from 'zod';
import { account360Query, contactQuery } from '../features/accounts/api';
import { ACCOUNT_TABS, AccountRecordPage } from '../features/accounts/pages/AccountRecordPage';
import { AccountsListPage } from '../features/accounts/pages/AccountsListPage';
import { CONTACT_TABS, ContactRecordPage } from '../features/accounts/pages/ContactRecordPage';
import { ContactsListPage } from '../features/accounts/pages/ContactsListPage';
import { TasksPage } from '../features/activities/pages/TasksPage';
import { dealQuery, pipelinesWithStagesQuery } from '../features/deals/api';
import { DEAL_TABS, DealRecordPage } from '../features/deals/pages/DealRecordPage';
import { DealsPage } from '../features/deals/pages/DealsPage';
import { ForecastPage } from '../features/deals/pages/ForecastPage';
import { LEAD_TABS, leadQuery, leadViewsQuery } from '../features/leads/api';
import { quoteQuery } from '../features/quotes/api';
import { QuoteBuilderPage } from '../features/quotes/pages/QuoteBuilderPage';
import { QuotesPage } from '../features/quotes/pages/QuotesPage';
import { DashboardPage } from '../features/reports/pages/DashboardPage';
import { ReportsPage } from '../features/reports/pages/ReportsPage';
import { preferencesQuery } from '../features/notifications/api';
import { NotificationPreferencesPage } from '../features/notifications/pages/NotificationPreferencesPage';
import { NotificationsPage } from '../features/notifications/pages/NotificationsPage';
import { SearchPage } from '../features/search/pages/SearchPage';
import { SettingsFrame } from '../features/settings/components/SettingsFrame';
import { AuditPage } from '../features/settings/pages/AuditPage';
import { FieldsPage } from '../features/settings/pages/FieldsPage';
import { ImportPage } from '../features/settings/pages/ImportPage';
import { PipelinesPage } from '../features/settings/pages/PipelinesPage';
import { UsersPage } from '../features/settings/pages/UsersPage';
import { LeadRecordPage } from '../features/leads/pages/LeadRecordPage';
import { LeadsListPage } from '../features/leads/pages/LeadsListPage';
import { meQuery } from '../shared/auth/me';
import type { MessageKey } from '../shared/i18n/messages';
import { tokenStore } from '../shared/auth/tokens';
import { AuthLayout } from './auth/AuthLayout';
import { AcceptInvitePage } from './auth/AcceptInvitePage';
import { LoginPage } from './auth/LoginPage';
import { NotFound, RouteError } from './errors';
import { SessionsPage, sessionsQuery } from './settings/SessionsPage';
import { AppShell } from './shell/AppShell';

export interface RouterContext {
  readonly queryClient: QueryClient;
}

const rootRoute = createRootRouteWithContext<RouterContext>()({
  component: Outlet,
  notFoundComponent: NotFound,
  errorComponent: RouteError,
});

// --- public ------------------------------------------------------------------

const authLayout = createRoute({ getParentRoute: () => rootRoute, id: 'auth', component: AuthLayout });

const loginSearch = z.object({
  next: z.string().startsWith('/').optional().catch(undefined),
  reason: z.enum(['expired']).optional().catch(undefined),
});

export const loginRoute = createRoute({
  getParentRoute: () => authLayout,
  path: '/login',
  validateSearch: (search) => loginSearch.parse(search),
  beforeLoad: ({ search }) => {
    if (tokenStore.hasSession()) throw redirect({ to: search.next ?? '/' });
  },
  component: LoginPage,
});

export const acceptInviteRoute = createRoute({
  getParentRoute: () => authLayout,
  path: '/accept-invite',
  validateSearch: (search) => z.object({ token: z.string().catch('') }).parse(search),
  component: AcceptInvitePage,
});

// --- authenticated -----------------------------------------------------------

export const appLayout = createRoute({
  getParentRoute: () => rootRoute,
  id: 'app',
  beforeLoad: async ({ context, location }) => {
    if (!tokenStore.hasSession()) {
      throw redirect({ to: '/login', search: { next: location.href } });
    }
    // The capability map drives the nav and every conditional control.
    await context.queryClient.ensureQueryData(meQuery);
  },
  component: AppShell,
  errorComponent: RouteError,
});

export const homeRoute = createRoute({
  getParentRoute: () => appLayout,
  path: '/',
  // FR-09.1: home is the role dashboard; the role and range are in the URL.
  validateSearch: (search) =>
    z
      .object({
        dashboard: z.enum(['founder', 'rep', 'csm']).optional().catch(undefined),
        range: z.enum(['30d', '90d', '365d']).optional().catch(undefined),
      })
      .parse(search),
  component: DashboardPage,
  staticData: { title: 'nav.home' },
});

// --- reports (FR-09.2) ---------------------------------------------------------

export const reportsRoute = createRoute({
  getParentRoute: () => appLayout,
  path: '/reports',
  validateSearch: (search) =>
    z
      .object({
        report: z.string().max(60).optional().catch(undefined),
        range: z.enum(['30d', '90d', '365d']).optional().catch(undefined),
      })
      .parse(search),
  component: ReportsPage,
  staticData: { title: 'nav.reports' },
});

// --- settings (FR-01.4, FR-01.6, FR-04.1, FR-12.2, FR-12.4, FR-14.1) ----------------

/** A settings page inside the console frame, refused politely without its capability. */
function inSettings(Page: () => JSX.Element, requires?: string) {
  return function SettingsRoute() {
    return (
      <SettingsFrame requires={requires}>
        <Page />
      </SettingsFrame>
    );
  };
}

export const settingsIndexRoute = createRoute({
  getParentRoute: () => appLayout,
  path: '/settings',
  beforeLoad: () => {
    throw redirect({ to: '/settings/sessions' });
  },
});

export const sessionsRoute = createRoute({
  getParentRoute: () => appLayout,
  path: '/settings/sessions',
  loader: ({ context }) => context.queryClient.ensureQueryData(sessionsQuery),
  component: inSettings(SessionsPage),
  staticData: { title: 'sessions.title' },
});

export const usersSettingsRoute = createRoute({
  getParentRoute: () => appLayout,
  path: '/settings/users',
  component: inSettings(UsersPage, 'user.manage'),
  staticData: { title: 'settings.nav.users' },
});

export const pipelinesSettingsRoute = createRoute({
  getParentRoute: () => appLayout,
  path: '/settings/pipelines',
  validateSearch: (search) => z.object({ pipeline: z.string().max(60).optional().catch(undefined) }).parse(search),
  component: inSettings(PipelinesPage, 'pipeline.configure'),
  staticData: { title: 'settings.nav.pipelines' },
});

export const fieldsSettingsRoute = createRoute({
  getParentRoute: () => appLayout,
  path: '/settings/fields',
  validateSearch: (search) =>
    z
      .object({
        object: z.enum(['lead', 'contact', 'account', 'opportunity']).optional().catch(undefined),
        picklist: z.string().max(60).optional().catch(undefined),
      })
      .parse(search),
  component: inSettings(FieldsPage, 'field.configure'),
  staticData: { title: 'settings.nav.fields' },
});

export const importSettingsRoute = createRoute({
  getParentRoute: () => appLayout,
  path: '/settings/import',
  component: inSettings(ImportPage, 'import.run'),
  staticData: { title: 'settings.nav.import' },
});

export const auditSettingsRoute = createRoute({
  getParentRoute: () => appLayout,
  path: '/settings/audit',
  validateSearch: (search) =>
    z
      .object({
        action: z.string().max(40).optional().catch(undefined),
        objectType: z.string().max(60).optional().catch(undefined),
        actor: z.string().uuid().optional().catch(undefined),
      })
      .parse(search),
  component: inSettings(AuditPage, 'audit.read'),
  staticData: { title: 'settings.nav.audit' },
});

// --- search (FR-12.1) ------------------------------------------------------------

export const searchRoute = createRoute({
  getParentRoute: () => appLayout,
  path: '/search',
  validateSearch: (search) =>
    z
      .object({
        q: z.string().max(200).optional().catch(undefined),
        type: z.enum(['lead', 'contact', 'account', 'opportunity', 'note']).optional().catch(undefined),
      })
      .parse(search),
  component: SearchPage,
  staticData: { title: 'search.title' },
});

// --- notifications (FR-13.1) -----------------------------------------------------

export const notificationsRoute = createRoute({
  getParentRoute: () => appLayout,
  path: '/notifications',
  validateSearch: (search) => z.object({ show: z.enum(['unread']).optional().catch(undefined) }).parse(search),
  component: NotificationsPage,
  staticData: { title: 'notifications.title' },
});

export const notificationPreferencesRoute = createRoute({
  getParentRoute: () => appLayout,
  path: '/settings/notifications',
  loader: ({ context }) => context.queryClient.ensureQueryData(preferencesQuery),
  component: inSettings(NotificationPreferencesPage),
  staticData: { title: 'notifications.preferences.title' },
});

// --- leads (FR-02) -------------------------------------------------------------

/** The URL is the source of truth for the list: view, filter DSL, sort and the open quick view. */
const leadsSearch = z.object({
  view: z.string().max(63).optional().catch(undefined),
  filter: z.string().max(2000).optional().catch(undefined),
  sort: z.string().max(120).optional().catch(undefined),
  lead: z.string().uuid().optional().catch(undefined),
});

export const leadsRoute = createRoute({
  getParentRoute: () => appLayout,
  path: '/leads',
  validateSearch: (search) => leadsSearch.parse(search),
  loader: ({ context }) => context.queryClient.ensureQueryData(leadViewsQuery),
  component: LeadsListPage,
  staticData: { title: 'nav.leads' },
});

export const leadRecordRoute = createRoute({
  getParentRoute: () => appLayout,
  path: '/leads/$leadId',
  validateSearch: (search) => z.object({ tab: z.enum(LEAD_TABS).optional().catch(undefined) }).parse(search),
  loader: ({ context, params }) => context.queryClient.ensureQueryData(leadQuery(params.leadId)),
  component: LeadRecordPage,
  staticData: { title: 'nav.leads' },
});

// --- deals (FR-04) -------------------------------------------------------------

const dealsSearch = z.object({
  pipeline: z.string().max(60).optional().catch(undefined),
  view: z.enum(['board', 'list', 'stale']).optional().catch(undefined),
  owner: z.string().uuid().optional().catch(undefined),
  status: z.enum(['open', 'won', 'lost']).optional().catch(undefined),
  sort: z.string().max(120).optional().catch(undefined),
  minAmount: z.coerce.number().nonnegative().optional().catch(undefined),
});

export const dealsRoute = createRoute({
  getParentRoute: () => appLayout,
  path: '/deals',
  validateSearch: (search) => dealsSearch.parse(search),
  loader: ({ context }) => context.queryClient.ensureQueryData(pipelinesWithStagesQuery),
  component: DealsPage,
  staticData: { title: 'nav.deals' },
});

export const dealRecordRoute = createRoute({
  getParentRoute: () => appLayout,
  path: '/deals/$dealId',
  validateSearch: (search) => z.object({ tab: z.enum(DEAL_TABS).optional().catch(undefined) }).parse(search),
  loader: ({ context, params }) => context.queryClient.ensureQueryData(dealQuery(params.dealId)),
  component: DealRecordPage,
  staticData: { title: 'nav.deals' },
});

export const forecastRoute = createRoute({
  getParentRoute: () => appLayout,
  path: '/forecast',
  validateSearch: (search) =>
    z
      .object({
        granularity: z.enum(['month', 'quarter']).optional().catch(undefined),
        pipeline: z.string().max(60).optional().catch(undefined),
        groupBy: z.enum(['owner']).optional().catch(undefined),
      })
      .parse(search),
  component: ForecastPage,
  staticData: { title: 'nav.forecast' },
});

// --- accounts and contacts (FR-03) ---------------------------------------------

const listSearch = z.object({
  filter: z.string().max(2000).optional().catch(undefined),
  sort: z.string().max(120).optional().catch(undefined),
});

export const accountsRoute = createRoute({
  getParentRoute: () => appLayout,
  path: '/accounts',
  validateSearch: (search) => listSearch.parse(search),
  component: AccountsListPage,
  staticData: { title: 'nav.accounts' },
});

export const accountRecordRoute = createRoute({
  getParentRoute: () => appLayout,
  path: '/accounts/$accountId',
  validateSearch: (search) => z.object({ tab: z.enum(ACCOUNT_TABS).optional().catch(undefined) }).parse(search),
  loader: ({ context, params }) => context.queryClient.ensureQueryData(account360Query(params.accountId)),
  component: AccountRecordPage,
  staticData: { title: 'nav.accounts' },
});

export const contactsRoute = createRoute({
  getParentRoute: () => appLayout,
  path: '/contacts',
  validateSearch: (search) => listSearch.parse(search),
  component: ContactsListPage,
  staticData: { title: 'nav.contacts' },
});

export const contactRecordRoute = createRoute({
  getParentRoute: () => appLayout,
  path: '/contacts/$contactId',
  validateSearch: (search) => z.object({ tab: z.enum(CONTACT_TABS).optional().catch(undefined) }).parse(search),
  loader: ({ context, params }) => context.queryClient.ensureQueryData(contactQuery(params.contactId)),
  component: ContactRecordPage,
  staticData: { title: 'nav.contacts' },
});

// --- tasks (FR-05.4) -----------------------------------------------------------

export const tasksRoute = createRoute({
  getParentRoute: () => appLayout,
  path: '/tasks',
  validateSearch: (search) =>
    z
      .object({
        assignee: z.string().uuid().optional().catch(undefined),
        status: z.enum(['open', 'in_progress', 'completed']).optional().catch(undefined),
      })
      .parse(search),
  component: TasksPage,
  staticData: { title: 'nav.tasks' },
});

// --- quotes (FR-07) ------------------------------------------------------------

export const quotesRoute = createRoute({
  getParentRoute: () => appLayout,
  path: '/quotes',
  validateSearch: (search) =>
    z
      .object({
        status: z
          .enum(['draft', 'pending_approval', 'approved', 'rejected', 'sent', 'accepted', 'declined', 'expired'])
          .optional()
          .catch(undefined),
      })
      .parse(search),
  component: QuotesPage,
  staticData: { title: 'nav.quotes' },
});

export const quoteRoute = createRoute({
  getParentRoute: () => appLayout,
  path: '/quotes/$quoteId',
  loader: ({ context, params }) => context.queryClient.ensureQueryData(quoteQuery(params.quoteId)),
  component: QuoteBuilderPage,
  staticData: { title: 'nav.quotes' },
});

declare module '@tanstack/react-router' {
  interface StaticDataRouteOption {
    title?: MessageKey;
  }
  interface Register {
    router: ReturnType<typeof createAppRouter>;
  }
}

export const routeTree = rootRoute.addChildren([
  authLayout.addChildren([loginRoute, acceptInviteRoute]),
  appLayout.addChildren([
    homeRoute,
    sessionsRoute,
    notificationsRoute,
    notificationPreferencesRoute,
    searchRoute,
    settingsIndexRoute,
    usersSettingsRoute,
    pipelinesSettingsRoute,
    fieldsSettingsRoute,
    importSettingsRoute,
    auditSettingsRoute,
    leadsRoute,
    leadRecordRoute,
    dealsRoute,
    dealRecordRoute,
    forecastRoute,
    accountsRoute,
    accountRecordRoute,
    contactsRoute,
    contactRecordRoute,
    tasksRoute,
    quotesRoute,
    quoteRoute,
    reportsRoute,
  ]),
]);

export function createAppRouter(queryClient: QueryClient) {
  return createRouter({
    routeTree,
    context: { queryClient },
    defaultPreload: 'intent',
    // Loaders read through TanStack Query, which owns caching; the router only prefetches.
    defaultPreloadStaleTime: 0,
    defaultPendingMs: 150,
    scrollRestoration: true,
  });
}
