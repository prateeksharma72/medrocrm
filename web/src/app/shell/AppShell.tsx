import { Avatar, CommandPalette, IconButton, Kbd, Tooltip, cn, useCommandPaletteShortcut, type CommandItem } from '@medro/design-system';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, Outlet, useMatches, useNavigate, useRouter, useRouterState } from '@tanstack/react-router';
import { ArrowRight, Layers, LogOut, MonitorSmartphone, Moon, MoreHorizontal, PanelLeftClose, PanelLeftOpen, Plus, Rows3, Search, Sun } from 'lucide-react';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { pipelinesWithStagesQuery } from '../../features/deals/api';
import { directoryQuery } from '../../features/leads/api';
import { unreadQuery } from '../../features/notifications/api';
import { MIN_QUERY, SEARCH_TYPES, SEARCH_TYPE_ICON, SEARCH_TYPE_LABEL, hitHref, searchQuery } from '../../features/search/api';
import { useMe } from '../../shared/auth/me';
import { useDebounced } from '../../shared/hooks/useDebounced';
import { useT } from '../../shared/i18n/useT';
import { usePreferences } from '../../shared/ui/preferences';
import { NAV_FOOTER, NAV_ITEMS, visibleNav, type NavItem } from './nav';
import { NotificationBell } from './NotificationBell';
import logo from '../../assets/medro-logo.png';
import { ToolbarSlotProvider } from './Toolbar';
import { signOut, UserMenu } from './UserMenu';

/**
 * AppShell: a full-height sidebar — wordmark, navigation with counts, the
 * pipelines, the team — and a toolbar row above the page. The search field is
 * the shell's; the actions beside it (sort, filters, "me", the primary action)
 * belong to the page and arrive through `ToolbarActions`. Below md the sidebar
 * becomes bottom tabs.
 */
export function AppShell() {
  const t = useT();
  const me = useMe();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const expanded = usePreferences((state) => state.navExpanded);
  const toggleNav = usePreferences((state) => state.toggleNav);
  const setTheme = usePreferences((state) => state.setTheme);
  const theme = usePreferences((state) => state.theme);
  const isDark = theme === 'dark' || (theme === 'system' && typeof window !== 'undefined' && window.matchMedia('(prefers-color-scheme: dark)').matches);
  const setDensity = usePreferences((state) => state.setDensity);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const pathname = useRouterState({ select: (state) => state.location.pathname });
  const locationSearch = useRouterState({ select: (state) => state.location.search as { pipeline?: string } });
  const matches = useMatches();
  const titleKey = [...matches].reverse().find((match) => match.staticData?.title)?.staticData?.title;

  const nav = visibleNav(NAV_ITEMS, me.capabilities);
  const footer = visibleNav(NAV_FOOTER, me.capabilities);
  const pipelines = useQuery(pipelinesWithStagesQuery);
  const people = useQuery(directoryQuery);
  const unread = useQuery(unreadQuery).data ?? 0;
  const counts: Record<string, number | undefined> = { activity: unread > 0 ? unread : undefined };
  const members = (people.data ?? []).slice(0, 5);

  useCommandPaletteShortcut(setPaletteOpen);

  // "/" opens search from anywhere that is not already a text field.
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== '/' || event.metaKey || event.ctrlKey) return;
      const target = event.target as HTMLElement;
      if (target.closest('input, textarea, select, [contenteditable="true"]')) return;
      event.preventDefault();
      setPaletteOpen(true);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const go = useCallback((to: string) => void navigate({ to }), [navigate]);

  // FR-12.1: typeahead. The palette's own filter runs over these too, so each
  // hit carries the query as a keyword — a trigram match must not be hidden.
  const router = useRouter();
  const [paletteQuery, setPaletteQuery] = useState('');
  const typed = useDebounced(paletteQuery.trim(), 200);
  const typeahead = useQuery({ ...searchQuery(typed, { limit: 5 }), enabled: paletteOpen && typed.length >= MIN_QUERY });

  const searchResults = useMemo<CommandItem[]>(() => {
    if (typed.length < MIN_QUERY || paletteQuery.trim().length < MIN_QUERY) return [];
    const hits = SEARCH_TYPES.flatMap((type) =>
      (typeahead.data?.[type] ?? []).flatMap((hit) => {
        const href = hitHref(hit);
        if (!href) return [];
        return [
          {
            id: `search-${hit.type}-${hit.id}`,
            group: t(SEARCH_TYPE_LABEL[type]),
            label: hit.title || hit.subtitle || hit.id,
            ...(hit.subtitle && hit.title ? { hint: hit.subtitle } : {}),
            icon: SEARCH_TYPE_ICON[type],
            keywords: [paletteQuery, typed],
            onSelect: () => void router.navigate({ href }),
          } satisfies CommandItem,
        ];
      }),
    );
    return [
      ...hits,
      {
        id: 'search-all',
        group: t('palette.group.search'),
        label: t('search.seeAll', { q: typed }),
        icon: ArrowRight,
        keywords: [paletteQuery, typed],
        onSelect: () => void navigate({ to: '/search', search: { q: typed } }),
      },
    ];
  }, [typed, paletteQuery, typeahead.data, t, router, navigate]);

  const commands = useMemo<CommandItem[]>(
    () => [
      ...[...nav, ...footer].map((item) => ({
        id: `nav-${item.key}`,
        group: t('palette.group.navigate'),
        label: t(item.label),
        icon: item.icon,
        ...(item.shortcut ? { shortcut: item.shortcut } : {}),
        onSelect: () => go(item.to),
      })),
      { id: 'nav-sessions', group: t('palette.group.navigate'), label: t('user.sessions'), icon: MonitorSmartphone, onSelect: () => go('/settings/sessions') },
      {
        id: 'pref-theme',
        group: t('palette.group.preferences'),
        label: t('palette.action.toggleTheme'),
        icon: Moon,
        onSelect: () => setTheme(document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark'),
      },
      {
        id: 'pref-density',
        group: t('palette.group.preferences'),
        label: t('palette.action.toggleDensity'),
        icon: Rows3,
        onSelect: () => setDensity(document.documentElement.dataset.density === 'compact' ? 'comfortable' : 'compact'),
      },
      { id: 'sign-out', group: t('palette.group.actions'), label: t('palette.action.signOut'), icon: LogOut, onSelect: () => void signOut(queryClient, navigate) },
    ],
    [nav, footer, t, go, setTheme, setDensity, queryClient, navigate],
  );

  return (
    <ToolbarSlotProvider>
      {(setSlot) => (
        <div className="flex h-screen overflow-hidden bg-canvas text-fg">
          <a href="#main" className="sr-only focus:not-sr-only focus:fixed focus:left-2 focus:top-2 focus:z-command focus:rounded-md focus:bg-surface focus:px-3 focus:py-2">
            {t('nav.skip')}
          </a>

          <nav
            aria-label={t('nav.main')}
            className={cn('hidden shrink-0 flex-col border-r border-line bg-surface transition-[width] duration-base ease-out md:flex', expanded ? 'w-nav' : 'w-rail')}
          >
            <div className={cn('flex h-topbar shrink-0 items-center', expanded ? 'justify-between pl-4 pr-3' : 'flex-col justify-center gap-2 py-3')}>
              <Link to="/" className="flex items-center gap-2.5" aria-label={t('app.name')}>
                <img src={logo} alt="" aria-hidden className="size-8 rounded-lg" />
                {expanded ? <span className="text-lg font-semibold tracking-tight text-fg">Medro</span> : null}
              </Link>
              <IconButton icon={expanded ? PanelLeftClose : PanelLeftOpen} label={expanded ? t('nav.collapse') : t('nav.expand')} onClick={toggleNav} size="sm" />
            </div>

            <div className="flex min-h-0 flex-1 flex-col gap-5 overflow-y-auto px-3 pb-4 pt-2">
              <ul className="flex flex-col gap-1">
                {nav.map((item) => (
                  <NavLink
                    key={item.key}
                    item={item}
                    expanded={expanded}
                    active={item.to === '/' ? pathname === '/' : pathname.startsWith(item.to)}
                    label={t(item.label)}
                    count={counts[item.key]}
                  />
                ))}
                {footer.map((item) => (
                  <NavLink key={item.key} item={item} expanded={expanded} active={pathname.startsWith('/settings')} label={t(item.label)} />
                ))}
              </ul>

              {expanded && (pipelines.data ?? []).length > 0 ? (
                <section aria-labelledby="nav-pipelines" className="border-t border-line pt-5">
                  <h2 id="nav-pipelines" className="px-3 pb-2 text-xs font-medium text-fg-muted">
                    {t('nav.pipelines')}
                  </h2>
                  <ul className="flex flex-col gap-0.5">
                    {pipelines.data!
                      .filter((pipeline) => pipeline.active)
                      .map((pipeline) => {
                        const active = pathname.startsWith('/deals') && locationSearch.pipeline === pipeline.key;
                        return (
                          <li key={pipeline.id}>
                            <Link
                              to="/deals"
                              search={{ pipeline: pipeline.key }}
                              aria-current={active ? 'page' : undefined}
                              className={cn(
                                'flex h-9 items-center gap-3 rounded-lg px-3 text-sm transition-colors duration-fast',
                                active ? 'bg-selected font-medium text-fg' : 'text-fg-secondary hover:bg-hover hover:text-fg',
                              )}
                            >
                              <Layers className="size-[1.125rem] shrink-0" aria-hidden />
                              <span className="min-w-0 flex-1 truncate">{pipeline.name}</span>
                              <span className="tabular rounded-md bg-subtle px-1.5 text-xs font-medium text-fg-secondary">{pipeline.stages.length}</span>
                            </Link>
                          </li>
                        );
                      })}
                  </ul>
                </section>
              ) : null}

              {expanded && members.length > 0 ? (
                <section aria-labelledby="nav-members" className="border-t border-line pt-5">
                  <div className="flex items-center justify-between px-3 pb-2">
                    <h2 id="nav-members" className="text-xs font-medium text-fg-muted">
                      {t('nav.members')}
                    </h2>
                    {me.capabilities['user.manage'] ? (
                      <Link to="/settings/users" aria-label={t('nav.inviteMember')} className="rounded-md p-0.5 text-fg-muted transition-colors duration-fast hover:bg-hover hover:text-fg">
                        <Plus className="size-4" aria-hidden />
                      </Link>
                    ) : null}
                  </div>
                  <ul className="flex flex-col gap-2">
                    {members.map((person) => (
                      <li key={person.id} className="flex items-center gap-3 px-3">
                        <span className="relative shrink-0">
                          <Avatar name={person.fullName} size="md" />
                          {person.id === me.user.id ? (
                            <span aria-hidden className="absolute -bottom-0.5 -right-0.5 size-2.5 rounded-full border-2 border-surface bg-success" />
                          ) : null}
                        </span>
                        <span className="min-w-0">
                          <span className="block truncate text-sm text-fg">{person.fullName}</span>
                          <span className="block truncate text-xs capitalize text-fg-muted">{person.roleKey.replace(/_/g, ' ')}</span>
                        </span>
                      </li>
                    ))}
                  </ul>
                </section>
              ) : null}
            </div>

            <div className={cn('flex shrink-0 items-center gap-2 border-t border-line py-3', expanded ? 'px-3' : 'justify-center')}>
              <div className={cn('min-w-0', expanded && 'flex-1')}>
                <UserMenu compact={!expanded} />
              </div>
              {expanded ? <IconButton icon={LogOut} label={t('nav.signOut')} size="sm" onClick={() => void signOut(queryClient, navigate)} /> : null}
            </div>
          </nav>

          <div className="flex min-w-0 flex-1 flex-col">
            <header className="flex h-topbar shrink-0 items-center gap-3 border-b border-line bg-surface px-6">
              <h2 className="sr-only">{titleKey ? t(titleKey) : null}</h2>
              <div ref={setSlot} className="flex min-w-0 items-center gap-2" />
              <button
                type="button"
                onClick={() => setPaletteOpen(true)}
                aria-label={t('topbar.searchShortcut')}
                className="ml-auto flex h-10 min-w-0 flex-1 items-center gap-2.5 rounded-full border border-line-strong bg-surface px-4 text-sm text-fg-muted transition-shadow duration-fast hover:shadow-md md:max-w-xs"
              >
                <Search className="size-4 shrink-0 text-fg" aria-hidden />
                <span className="truncate text-left">{t('topbar.search')}</span>
                <Kbd className="ml-auto hidden md:inline-flex">Ctrl K</Kbd>
              </button>
              <IconButton
                icon={isDark ? Sun : Moon}
                label={t('palette.action.toggleTheme')}
                onClick={() => setTheme(isDark ? 'light' : 'dark')}
              />
              <NotificationBell />
            </header>

            <main id="main" tabIndex={-1} className="flex min-h-0 min-w-0 flex-1 flex-col overflow-auto outline-none">
              <Outlet />
            </main>

            {/* FR-15.1: below md the sidebar is gone, so navigation lives in bottom tabs. */}
            <nav aria-label={t('nav.tabs')} className="flex shrink-0 items-stretch gap-1 border-t border-line bg-surface px-2 py-1.5 md:hidden">
              {nav.slice(0, 4).map((item) => {
                const active = item.to === '/' ? pathname === '/' : pathname.startsWith(item.to);
                const Icon = item.icon;
                return (
                  <Link
                    key={item.key}
                    to={item.to}
                    aria-current={active ? 'page' : undefined}
                    className={cn(
                      'flex flex-1 flex-col items-center gap-0.5 rounded-md px-1 py-1.5 text-xs font-medium transition-colors duration-fast',
                      active ? 'bg-selected text-fg' : 'text-fg-secondary',
                    )}
                  >
                    <Icon className="size-5" aria-hidden />
                    <span className="truncate">{t(item.label)}</span>
                  </Link>
                );
              })}
              <button type="button" onClick={() => setPaletteOpen(true)} className="flex flex-1 flex-col items-center gap-0.5 rounded-md px-1 py-1.5 text-xs font-medium text-fg-secondary">
                <MoreHorizontal className="size-5" aria-hidden />
                <span>{t('nav.more')}</span>
              </button>
            </nav>
          </div>

          <CommandPalette
            open={paletteOpen}
            onOpenChange={(open) => {
              setPaletteOpen(open);
              if (!open) setPaletteQuery('');
            }}
            items={commands}
            results={searchResults}
            onQueryChange={setPaletteQuery}
            searching={typeahead.isFetching}
            placeholder={t('palette.placeholder')}
          />
        </div>
      )}
    </ToolbarSlotProvider>
  );
}

function NavLink({ item, expanded, active, label, count }: { item: NavItem; expanded: boolean; active: boolean; label: string; count?: number | undefined }) {
  const Icon = item.icon;
  const link = (
    <Link
      to={item.to}
      aria-current={active ? 'page' : undefined}
      className={cn(
        'flex h-9 items-center gap-3 rounded-lg text-sm transition-colors duration-fast',
        expanded ? 'px-3' : 'justify-center',
        active ? 'bg-selected font-medium text-fg' : 'text-fg-secondary hover:bg-hover hover:text-fg',
      )}
    >
      <Icon className="size-[1.125rem] shrink-0" aria-hidden />
      {expanded ? <span className="min-w-0 flex-1 truncate">{label}</span> : <span className="sr-only">{label}</span>}
      {expanded && count ? <span className="tabular rounded-md bg-subtle px-1.5 text-xs font-medium text-fg-secondary">{count > 99 ? '99+' : count}</span> : null}
    </Link>
  );
  return <li>{expanded ? link : <Tooltip content={label} side="right">{link}</Tooltip>}</li>;
}
