import { CanvasBackdrop } from '@medro/design-system';
import { Outlet } from '@tanstack/react-router';
import { useT } from '../../shared/i18n/useT';

/** AuthPage template (TAD 4.4): a centred card on the canvas. */
export function AuthLayout() {
  const t = useT();
  return (
    <main className="flex min-h-screen flex-col items-center justify-center px-4 py-12">
      <CanvasBackdrop />
      <div className="mb-6 flex items-center gap-2">
        <span aria-hidden className="flex size-9 items-center justify-center rounded-lg bg-action text-sm font-semibold text-action-on shadow-sm">
          M
        </span>
        <span className="text-lg font-semibold text-fg">{t('app.name')}</span>
      </div>
      <div className="glass-1 w-full max-w-sm p-6">
        <Outlet />
      </div>
    </main>
  );
}
