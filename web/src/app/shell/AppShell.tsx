import { CommandPalette, IconButton, Kbd, Tooltip, cn, useCommandPaletteShortcut, type CommandItem } from '@medro/design-system';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, Outlet, useMatches, useNavigate, useRouter, useRouterState } from '@tanstack/react-router';
import { ArrowRight, LogOut, MonitorSmartphone, Moon, MoreHorizontal, PanelLeftClose, PanelLeftOpen, Rows3, Search } from 'lucide-react';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { MIN_QUERY, SEARCH_TYPES, SEARCH_TYPE_ICON, SEARCH_TYPE_LABEL, hitHref, searchQuery } from '../../features/search/api';
import { useMe } from '../../shared/auth/me';
import { useDebounced } from '../../shared/hooks/useDebounced';
import { useT } from '../../shared/i18n/useT';
import { usePreferences } from '../../shared/ui/preferences';
import { NAV_FOOTER, NAV_ITEMS, visibleNav, type NavItem } from './nav';
import { NotificationBell } from './NotificationBell';
import { signOut, UserMenu } from './UserMenu';

/**
 * AppShell (TAD 4.3 patterns): a 56px icon rail that expands to a labelled nav,
 * a 48px topbar with search, notifications and the user menu, and the page.
 * Below md the rail becomes bottom tabs (feature 12).
 */
export function AppShell() {
  const t = useT();
  const me = useMe();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const expanded = usePreferences((state) => state.navExpanded);
  const toggleNav = usePreferences((state) => state.toggleNav);
  const setTheme = usePreferences((state) => state.setTheme);
  const setDensity = usePreferences((state) => state.setDensity);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const pathname = useRouterState({ select: (state) => state.location.pathname });
  const matches = useMatches();
  const titleKey = [...matches].reverse().find((match) => match.staticData?.title)?.staticData?.title;

  const nav = visibleNav(NAV_ITEMS, me.capabilities);
  const footer = visibleNav(NAV_FOOTER, me.capabilities);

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
      {
        id: 'nav-sessions',
        group: t('palette.group.navigate'),
        label: t('user.sessions'),
        icon: MonitorSmartphone,
        onSelect: () => go('/settings/sessions'),
      },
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
      {
        id: 'sign-out',
        group: t('palette.group.actions'),
        label: t('palette.action.signOut'),
        icon: LogOut,
        onSelect: () => void signOut(queryClient, navigate),
      },
    ],
    [nav, footer, t, go, setTheme, setDensity, queryClient, navigate],
  );

  return (
    <div className="flex h-screen overflow-hidden bg-canvas text-fg">
      <a href="#main" className="sr-only focus:not-sr-only focus:fixed focus:left-2 focus:top-2 focus:z-command focus:rounded-md focus:bg-surface focus:px-3 focus:py-2">
        {t('nav.skip')}
      </a>

      <nav
        aria-label={t('nav.main')}
        className={cn(
          'hidden shrink-0 flex-col border-r border-line bg-surface transition-[width] duration-base ease-out md:flex',
          expanded ? 'w-nav' : 'w-rail',
        )}
      >
        <div className={cn('flex h-topbar items-center gap-2 border-b border-line', expanded ? 'px-3' : 'justify-center')}>
          <span aria-hidden className="flex size-8 shrink-0 items-center justify-center rounded-md bg-action text-sm font-semibold text-action-on">
            M
          </span>
          {expanded ? <span className="truncate text-base font-semibold">{t('app.name')}</span> : null}
        </div>
        <ul className="flex flex-1 flex-col gap-0.5 p-2">
          {nav.map((item) => (
            <NavLink key={item.key} item={item} expanded={expanded} active={item.to === '/' ? pathname === '/' : pathname.startsWith(item.to)} label={t(item.label)} />
          ))}
        </ul>
        <ul className="flex flex-col gap-0.5 border-t border-line p-2">
          {footer.map((item) => (
            <NavLink key={item.key} item={item} expanded={expanded} active={pathname.startsWith('/settings')} label={t(item.label)} />
          ))}
          <li>
            <IconButton
              icon={expanded ? PanelLeftClose : PanelLeftOpen}
              label={expanded ? t('nav.collapse') : t('nav.expand')}
              onClick={toggleNav}
              className={cn(expanded && 'ml-auto')}
            />
          </li>
        </ul>
      </nav>

      <div className="flex min-w-0 flex-1 flex-col">
        <header className="flex h-topbar shrink-0 items-center gap-3 border-b border-line bg-surface px-4">
          <h2 className="min-w-0 truncate text-base font-semibold">{titleKey ? t(titleKey) : null}</h2>
          <button
            type="button"
            onClick={() => setPaletteOpen(true)}
            aria-label={t('topbar.searchShortcut')}
            className="ml-auto flex h-8 w-64 max-w-[40vw] items-center gap-2 rounded-md border border-line bg-canvas px-2.5 text-sm text-fg-muted transition-colors duration-fast hover:border-line-strong"
          >
            <Search className="size-4" aria-hidden />
            <span className="flex-1 text-left">{t('topbar.search')}</span>
            <Kbd>Ctrl K</Kbd>
          </button>
          <NotificationBell />
          <UserMenu />
        </header>
        <main id="main" tabIndex={-1} className="flex min-h-0 min-w-0 flex-1 flex-col overflow-auto outline-none">
          <Outlet />
        </main>

        {/* FR-15.1: below md the rail is gone, so navigation lives in bottom tabs. */}
        <nav aria-label={t('nav.tabs')} className="flex shrink-0 items-stretch gap-1 border-t border-line bg-surface px-2 py-1 md:hidden">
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
                  active ? 'bg-selected text-fg-link' : 'text-fg-secondary',
                )}
              >
                <Icon className="size-5" strokeWidth={1.75} aria-hidden />
                <span className="truncate">{t(item.label)}</span>
              </Link>
            );
          })}
          <button
            type="button"
            onClick={() => setPaletteOpen(true)}
            className="flex flex-1 flex-col items-center gap-0.5 rounded-md px-1 py-1.5 text-xs font-medium text-fg-secondary"
          >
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
  );
}

function NavLink({ item, expanded, active, label }: { item: NavItem; expanded: boolean; active: boolean; label: string }) {
  const Icon = item.icon;
  const link = (
    <Link
      to={item.to}
      aria-current={active ? 'page' : undefined}
      className={cn(
        'flex h-9 items-center gap-2.5 rounded-md text-sm font-medium transition-colors duration-fast',
        expanded ? 'px-2.5' : 'justify-center',
        active ? 'bg-selected text-fg-link' : 'text-fg-secondary hover:bg-hover hover:text-fg',
      )}
    >
      <Icon className="size-4 shrink-0" strokeWidth={1.75} aria-hidden />
      {expanded ? <span className="truncate">{label}</span> : <span className="sr-only">{label}</span>}
    </Link>
  );
  return <li>{expanded ? link : <Tooltip content={label} side="right">{link}</Tooltip>}</li>;
}
