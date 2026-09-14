import { fetchEventSource } from '@microsoft/fetch-event-source';
import { refreshSession } from './transport';
import { tokenStore } from '../auth/tokens';

/**
 * Server-Sent Events with the bearer token.
 *
 * The browser's EventSource cannot send an Authorization header, and the
 * notification stream is authenticated like every other route, so this uses
 * fetch-based SSE. On a 401 it rotates the token and reconnects; on a network
 * drop it backs off and reconnects, and the caller refetches whatever it may
 * have missed (the stream has no replay).
 */
class RetriableError extends Error {}
class FatalError extends Error {}

export function subscribe<T>(
  path: string,
  handlers: { onMessage: (data: T, event: string) => void; onOpen?: () => void; onReconnect?: () => void },
): () => void {
  const controller = new AbortController();
  let attempt = 0;

  void fetchEventSource(path, {
    signal: controller.signal,
    openWhenHidden: false,
    headers: {},
    fetch: async (input, init) => {
      if (tokenStore.accessExpired()) await refreshSession();
      const headers = new Headers(init?.headers);
      const token = tokenStore.access();
      if (token) headers.set('authorization', `Bearer ${token}`);
      headers.set('x-request-id', crypto.randomUUID());
      return fetch(input, { ...init, headers });
    },
    async onopen(response) {
      if (response.ok) {
        if (attempt > 0) handlers.onReconnect?.();
        attempt = 0;
        handlers.onOpen?.();
        return;
      }
      if (response.status === 401 && (await refreshSession())) throw new RetriableError('token rotated');
      if (response.status >= 400 && response.status < 500 && response.status !== 429) throw new FatalError(`stream refused ${response.status}`);
      throw new RetriableError(`stream ${response.status}`);
    },
    onmessage(message) {
      if (!message.data) return;
      try {
        handlers.onMessage(JSON.parse(message.data) as T, message.event);
      } catch {
        // A malformed frame is one lost notification, not a dead stream.
      }
    },
    onerror(error) {
      if (error instanceof FatalError) throw error;
      attempt += 1;
      return Math.min(30_000, 1_000 * 2 ** attempt);
    },
  }).catch(() => undefined);

  return () => controller.abort();
}
