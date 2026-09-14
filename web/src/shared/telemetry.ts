import * as Sentry from '@sentry/react';
import { ApiError } from '@medro/api-client';

/**
 * Error reporting and tracing (TAD 4.5). Both are off unless configured, so
 * local development sends nothing anywhere.
 *
 *  - Sentry (`VITE_SENTRY_DSN`): every captured error is tagged with the API
 *    request id, which is the same id on the server's log lines.
 *  - OpenTelemetry web (`VITE_OTEL_ENDPOINT`): fetch spans propagate
 *    `traceparent` to the same-origin API, so a browser span and the server's
 *    trace join. Loaded lazily so the tracer is not in the initial bundle.
 */
export function initTelemetry(): void {
  const dsn = import.meta.env.VITE_SENTRY_DSN as string | undefined;
  if (dsn) {
    Sentry.init({
      dsn,
      environment: import.meta.env.MODE,
      tracesSampleRate: 0,
      beforeSend(event, hint) {
        const error = hint.originalException;
        if (error instanceof ApiError) {
          event.tags = { ...event.tags, request_id: error.problem.traceId ?? 'none', status: String(error.status) };
          // A 4xx is the product working; only 5xx and client crashes are reported.
          if (error.status < 500) return null;
        }
        return event;
      },
    });
  }

  const endpoint = import.meta.env.VITE_OTEL_ENDPOINT as string | undefined;
  if (endpoint) {
    void import('./otel').then(({ startTracing }) => startTracing(endpoint));
  }
}

export function reportError(error: unknown): void {
  if (import.meta.env.VITE_SENTRY_DSN) Sentry.captureException(error);
}
