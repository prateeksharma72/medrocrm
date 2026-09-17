import logo from '../../assets/medro-logo.png';
import { Outlet } from '@tanstack/react-router';
import { useT } from '../../shared/i18n/useT';

/** AuthPage template (TAD 4.4): a centred card on the canvas. */
export function AuthLayout() {
  const t = useT();
  return (
    <main className="flex min-h-screen flex-col items-center justify-center px-4 py-12">

      <div className="mb-6 flex items-center gap-2">
        <img src={logo} alt="" aria-hidden className="size-9 rounded-lg" />
        <span className="text-lg font-semibold text-fg">{t('app.name')}</span>
      </div>
      <div className="panel w-full max-w-sm p-6">
        <Outlet />
      </div>
    </main>
  );
}
