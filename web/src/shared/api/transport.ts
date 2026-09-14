import { tokenStore, type TokenPair } from '../auth/tokens';

/**
 * The only `fetch` in the app (lint enforces it). Every API call goes through
 * the generated client, which calls this.
 *
 *  - **Request id.** Each request carries a fresh `x-request-id`; the server
 *    logs it on every line and echoes it as the problem document's `traceId`, so
 *    an error the user reports can be found in the logs.
 *  - **Refresh rotation.** An expired access token is refreshed before the call;
 *    a 401 triggers one refresh and one retry. Refreshes are single-flight: ten
 *    parallel queries that all see a 401 share one rotation — the refresh token
 *    is single-use, so a second rotation would revoke the session.
 *  - **Session end.** A failed refresh clears tokens and hands control to the
 *    router (`onSessionEnded`), which redirects to /login with `next`.
 */
let inFlight: Promise<boolean> | null = null;
let sessionEndedHandler: (() => void) | null = null;
export const lastRequest = { id: undefined as string | undefined };

export function onSessionEnded(handler: () => void): void {
  sessionEndedHandler = handler;
}

function newRequestId(): string {
  return crypto.randomUUID();
}

async function rotate(): Promise<boolean> {
  const refreshToken = tokenStore.refresh();
  if (!refreshToken) return false;
  try {
    const response = await fetch('/api/v1/auth/refresh', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-request-id': newRequestId() },
      body: JSON.stringify({ refreshToken }),
    });
    if (!response.ok) {
      // Another tab may have rotated first; if a newer token has appeared, use it.
      if (tokenStore.refresh() && tokenStore.refresh() !== refreshToken) return true;
      tokenStore.clear();
      return false;
    }
    tokenStore.set((await response.json()) as TokenPair);
    return true;
  } catch {
    // Network failure is not a signed-out session; leave tokens for the retry.
    return false;
  }
}

export function refreshSession(): Promise<boolean> {
  inFlight ??= rotate().finally(() => {
    inFlight = null;
  });
  return inFlight;
}

export async function authFetch(input: RequestInfo | URL, init: RequestInit = {}): Promise<Response> {
  const requestId = newRequestId();
  const send = () => {
    const headers = new Headers(init.headers);
    headers.set('x-request-id', requestId);
    const token = tokenStore.access();
    if (token) headers.set('authorization', `Bearer ${token}`);
    return fetch(input, { ...init, headers });
  };

  if (tokenStore.hasSession() && tokenStore.accessExpired()) await refreshSession();

  let response = await send();
  if (response.status === 401 && tokenStore.refresh()) {
    if (await refreshSession()) response = await send();
  }
  if (response.status === 401 && !String(input).includes('/auth/login')) {
    tokenStore.clear();
    sessionEndedHandler?.();
  }

  lastRequest.id = response.headers.get('x-request-id') ?? requestId;
  return response;
}
