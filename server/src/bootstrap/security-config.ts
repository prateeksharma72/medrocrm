/**
 * HTTP security settings (NFR-04), read from the environment at boot.
 *
 * Kept out of `AppConfig` because only the web tier reads them; a worker has no
 * listener to protect.
 *
 * **CORS is an allowlist, never a reflection of the Origin header.** In
 * production `CORS_ORIGINS` must be set explicitly — an empty value means no
 * cross-origin access at all, which fails closed. Locally the Vite dev server
 * is allowed by default so a fresh clone works.
 */
export interface SecurityConfig {
  readonly production: boolean;
  readonly corsOrigins: readonly string[];
  readonly rateLimitPerIpPerMinute: number;
  readonly rateLimitPerTokenPerMinute: number;
  /** Hops of proxy to trust for the client IP — 1 behind the ALB. */
  readonly trustProxy: number;
}

export function readSecurityConfig(env: NodeJS.ProcessEnv = process.env): SecurityConfig {
  const production = env.NODE_ENV === 'production';
  const origins = (env.CORS_ORIGINS ?? (production ? '' : 'http://localhost:5173'))
    .split(',')
    .map((origin) => origin.trim())
    .filter(Boolean);

  for (const origin of origins) {
    if (origin === '*' || !/^https?:\/\/[^/\s]+$/.test(origin)) {
      throw new Error(
        `CORS_ORIGINS contains "${origin}". List exact origins (scheme://host[:port]); ` +
          'a wildcard would let any site call the API with a user\'s token.',
      );
    }
  }

  return {
    production,
    corsOrigins: origins,
    rateLimitPerIpPerMinute: positive(env.RATE_LIMIT_PER_IP_PER_MINUTE, 300),
    rateLimitPerTokenPerMinute: positive(env.RATE_LIMIT_PER_TOKEN_PER_MINUTE, 600),
    trustProxy: Number(env.TRUST_PROXY_HOPS ?? (production ? 1 : 0)),
  };
}

function positive(raw: string | undefined, fallback: number): number {
  const value = Number(raw ?? fallback);
  if (!Number.isInteger(value) || value <= 0) {
    throw new Error(`Rate limits must be positive integers, not "${raw}".`);
  }
  return value;
}
