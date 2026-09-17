import { Avatar, Menu, type MenuItem } from '@medro/design-system';
import { useQueryClient, type QueryClient } from '@tanstack/react-query';
import { useNavigate, type UseNavigateResult } from '@tanstack/react-router';
import { BellRing, ChevronDown, LogOut, MonitorSmartphone } from 'lucide-react';
import { api } from '../../shared/api/client';
import { useMe } from '../../shared/auth/me';
import { tokenStore } from '../../shared/auth/tokens';
import { useT } from '../../shared/i18n/useT';
import { usePreferences } from '../../shared/ui/preferences';

/** Ends the session server-side (FR-01.5), then locally, whatever the server says. */
export async function signOut(queryClient: QueryClient, navigate: UseNavigateResult<string>): Promise<void> {
  try {
    await api.post('/api/v1/auth/logout');
  } catch {
    // The local session ends regardless; a failed call leaves a server session that expires on its own.
  }
  tokenStore.clear();
  queryClient.clear();
  await navigate({ to: '/login', search: {} });
}

export function UserMenu({ compact = false }: { compact?: boolean }) {
  const t = useT();
  const me = useMe();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const theme = usePreferences((state) => state.theme);
  const density = usePreferences((state) => state.density);
  const setTheme = usePreferences((state) => state.setTheme);
  const setDensity = usePreferences((state) => state.setDensity);

  const items: MenuItem[] = [
    { key: 'theme-light', label: `${t('user.theme')}: ${t('user.theme.light')}`, checked: theme === 'light', onSelect: () => setTheme('light') },
    { key: 'theme-dark', label: `${t('user.theme')}: ${t('user.theme.dark')}`, checked: theme === 'dark', onSelect: () => setTheme('dark') },
    { key: 'theme-system', label: `${t('user.theme')}: ${t('user.theme.system')}`, checked: theme === 'system', onSelect: () => setTheme('system') },
    { key: 'density-comfortable', label: `${t('user.density')}: ${t('user.density.comfortable')}`, checked: density === 'comfortable', onSelect: () => setDensity('comfortable'), separatorBefore: true },
    { key: 'density-compact', label: `${t('user.density')}: ${t('user.density.compact')}`, checked: density === 'compact', onSelect: () => setDensity('compact') },
    { key: 'sessions', label: t('user.sessions'), icon: MonitorSmartphone, onSelect: () => void navigate({ to: '/settings/sessions' }), separatorBefore: true },
    { key: 'notification-preferences', label: t('user.notificationPreferences'), icon: BellRing, onSelect: () => void navigate({ to: '/settings/notifications' }) },
    { key: 'sign-out', label: t('user.signOut'), icon: LogOut, onSelect: () => void signOut(queryClient, navigate), danger: true },
  ];

  return (
    <Menu
      label={
        <span className="flex flex-col">
          <span className="text-sm font-medium text-fg">{me.user.fullName}</span>
          <span className="text-xs text-fg-muted">{me.user.email}</span>
        </span>
      }
      items={items}
      side="top"
      align="center"
      trigger={
        <button
          type="button"
          aria-label={t('user.menu')}
          className="flex w-full min-w-0 items-center gap-2.5 rounded-lg p-1.5 text-left text-sm text-fg transition-colors duration-fast hover:bg-hover"
        >
          <Avatar name={me.user.fullName} size="md" />
          {compact ? null : (
            <>
              <span className="min-w-0 flex-1">
                <span className="block truncate font-medium">{me.user.fullName}</span>
                <span className="block truncate text-xs text-fg-muted">{me.user.email}</span>
              </span>
              <ChevronDown className="size-4 shrink-0 text-fg-muted" aria-hidden />
            </>
          )}
        </button>
      }
    />
  );
}
