/**
 * Token storage for the SPA (FR-01.5).
 *
 * The access token lives 10 minutes; the refresh token rotates on every use and
 * the server revokes the whole session on reuse. Both are kept in localStorage
 * so every tab shares one session and a refresh in one tab is seen by the others
 * (the `storage` event below) — otherwise two tabs would race to rotate the same
 * refresh token and the loser would be logged out.
 *
 * Known trade-off: localStorage is readable by any script on the origin. The
 * mitigations are the strict CSP on the API and SPA hosts, no third-party
 * scripts, and short-lived access tokens. An httpOnly refresh cookie would be
 * stronger and needs a server change to the refresh contract.
 */
export interface TokenPair {
  readonly accessToken: string;
  readonly refreshToken: string;
  readonly expiresIn: number;
}

interface Stored {
  readonly accessToken: string;
  readonly refreshToken: string;
  /** Epoch ms after which the access token is treated as expired (with a skew margin). */
  readonly expiresAt: number;
}

const KEY = 'medro.auth';
const SKEW_MS = 30_000;
type Listener = (signedIn: boolean) => void;
const listeners = new Set<Listener>();

function read(): Stored | null {
  try {
    const raw = localStorage.getItem(KEY);
    return raw ? (JSON.parse(raw) as Stored) : null;
  } catch {
    return null;
  }
}

export const tokenStore = {
  set(pair: TokenPair): void {
    const stored: Stored = {
      accessToken: pair.accessToken,
      refreshToken: pair.refreshToken,
      expiresAt: Date.now() + pair.expiresIn * 1000 - SKEW_MS,
    };
    localStorage.setItem(KEY, JSON.stringify(stored));
    listeners.forEach((listener) => listener(true));
  },
  clear(): void {
    localStorage.removeItem(KEY);
    listeners.forEach((listener) => listener(false));
  },
  access(): string | null {
    return read()?.accessToken ?? null;
  },
  refresh(): string | null {
    return read()?.refreshToken ?? null;
  },
  accessExpired(): boolean {
    const stored = read();
    return !stored || Date.now() >= stored.expiresAt;
  },
  hasSession(): boolean {
    return read() !== null;
  },
  subscribe(listener: Listener): () => void {
    listeners.add(listener);
    return () => listeners.delete(listener);
  },
};

// Another tab signed in, rotated, or signed out.
if (typeof window !== 'undefined') {
  window.addEventListener('storage', (event) => {
    if (event.key === KEY) listeners.forEach((listener) => listener(event.newValue !== null));
  });
}
