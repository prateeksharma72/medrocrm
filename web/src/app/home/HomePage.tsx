import { Card } from '@medro/design-system';
import { useMe } from '../../shared/auth/me';
import { useT } from '../../shared/i18n/useT';

/**
 * Home. The role dashboards (FR-09.1) replace this in feature 8; until then it
 * greets the signed-in user from `/me` so the shell has a real landing page.
 */
export function HomePage() {
  const t = useT();
  const me = useMe();
  const hour = new Date().getHours();
  const greeting = hour < 12 ? 'home.greeting.morning' : hour < 17 ? 'home.greeting.afternoon' : 'home.greeting.evening';
  const firstName = me.user.fullName.split(' ')[0] ?? me.user.fullName;

  return (
    <div className="flex flex-col gap-6 p-6">
      <div>
        <h1 className="text-2xl font-semibold text-fg">{t(greeting, { name: firstName })}</h1>
        <p className="mt-1 text-sm text-fg-muted">{t('home.subtitle')}</p>
      </div>
      <Card className="max-w-md p-4 text-sm text-fg-secondary">
        <p className="font-medium text-fg">{me.user.email}</p>
        <p className="mt-1 capitalize">{me.user.roleKey.replace(/_/g, ' ')}</p>
      </Card>
    </div>
  );
}
