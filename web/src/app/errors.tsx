import { Button, EmptyState, ErrorState } from '@medro/design-system';
import { useQueryErrorResetBoundary } from '@tanstack/react-query';
import { Link, useRouter, type ErrorComponentProps } from '@tanstack/react-router';
import { Compass } from 'lucide-react';
import { useEffect } from 'react';
import { describeError } from '../shared/api/client';
import { useT } from '../shared/i18n/useT';
import { reportError } from '../shared/telemetry';

/** Route-level error boundary: the failing route shows an error with retry; the shell stays usable. */
export function RouteError({ error, reset }: ErrorComponentProps) {
  const t = useT();
  const router = useRouter();
  const queryReset = useQueryErrorResetBoundary();
  const described = describeError(error);

  useEffect(() => {
    reportError(error);
    queryReset.reset();
  }, [error, queryReset]);

  const network = error instanceof TypeError && /fetch|network/i.test(error.message);

  return (
    <div className="flex flex-1 items-center justify-center p-8">
      <ErrorState
        title={network ? t('error.title') : described.title}
        description={network ? t('error.network') : described.detail}
        requestId={described.requestId}
        onRetry={() => {
          reset();
          void router.invalidate();
        }}
      />
    </div>
  );
}

export function NotFound() {
  const t = useT();
  return (
    <div className="flex flex-1 items-center justify-center p-8">
      <EmptyState
        icon={Compass}
        title={t('error.notFound.title')}
        description={t('error.notFound.description')}
        action={
          <Button asChild variant="primary">
            <Link to="/">{t('error.notFound.action')}</Link>
          </Button>
        }
      />
    </div>
  );
}
