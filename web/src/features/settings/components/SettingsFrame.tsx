import { EmptyState, cn } from '@medro/design-system';
import { Link, useRouterState } from '@tanstack/react-router';
import { Lock } from 'lucide-react';
import type { ReactNode } from 'react';
import { useMe } from '../../../shared/auth/me';
import type { MessageKey } from '../../../shared/i18n/messages';
import { useT } from '../../../shared/i18n/useT';

interface SettingsItem {
  readonly to: string;
  readonly label: MessageKey;
  /** Any one of these shows the item; empty means everyone. */
  readonly anyOf: readonly string[];
}

const ITEMS: readonly SettingsItem[] = [
  { to: '/settings/users', label: 'settings.nav.users', anyOf: ['user.manage'] },
  { to: '/settings/pipelines', label: 'settings.nav.pipelines', anyOf: ['pipeline.configure'] },
  { to: '/settings/fields', label: 'settings.nav.fields', anyOf: ['field.configure'] },
  { to: '/settings/import', label: 'settings.nav.import', anyOf: ['import.run'] },
  { to: '/settings/audit', label: 'settings.nav.audit', anyOf: ['audit.read'] },
  { to: '/settings/notifications', label: 'settings.nav.notifications', anyOf: [] },
  { to: '/settings/sessions', label: 'settings.nav.sessions', anyOf: [] },
];

/**
 * The settings console's frame: a section list filtered by the capability map,
 * and the page. A page the user lacks the capability for says so instead of
 * rendering — the server would refuse its requests anyway (FR-01.4).
 */
export function SettingsFrame({ children, requires }: { children: ReactNode; requires?: string | undefined }) {
  const t = useT();
  const me = useMe();
  const pathname = useRouterState({ select: (state) => state.location.pathname });
  const items = ITEMS.filter((item) => item.anyOf.length === 0 || item.anyOf.some((capability) => capability in me.capabilities));
  const allowed = !requires || requires in me.capabilities;

  return (
    <div className="flex min-h-0 flex-1 flex-col md:flex-row">
      <nav aria-label={t('settings.nav.label')} className="shrink-0 border-b border-line bg-surface p-3 md:w-56 md:border-b-0 md:border-r">
        <p className="px-2 pb-2 text-xs font-medium text-fg-secondary">{t('nav.settings')}</p>
        <ul className="flex gap-1 overflow-x-auto md:flex-col">
          {items.map((item) => {
            const active = pathname.startsWith(item.to);
            return (
              <li key={item.to}>
                <Link
                  to={item.to}
                  aria-current={active ? 'page' : undefined}
                  className={cn(
                    'block whitespace-nowrap rounded-md px-2.5 py-1.5 text-sm font-medium transition-colors duration-fast',
                    active ? 'bg-selected text-fg-link' : 'text-fg-secondary hover:bg-hover hover:text-fg',
                  )}
                >
                  {t(item.label)}
                </Link>
              </li>
            );
          })}
        </ul>
      </nav>
      <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-auto">
        {allowed ? (
          children
        ) : (
          <div className="p-6">
            <EmptyState icon={Lock} title={t('settings.noAccess.title')} description={t('settings.noAccess.body')} />
          </div>
        )}
      </div>
    </div>
  );
}
