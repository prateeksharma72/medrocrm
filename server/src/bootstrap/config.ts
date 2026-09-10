/**
 * Process configuration, read once at boot (TAD 2.12).
 *
 * One deployable, two roles. `MEDRO_ROLE` is the only thing that differs
 * between the HTTP tier and the workers — same image, same code (ADR-01), so
 * a worker cannot drift from the web tier's version of the domain.
 *
 * Everything here is validated at startup rather than at first use. A missing
 * DATABASE_URL should stop the container from reporting healthy, not surface
 * as a 500 on the first request that happens to touch the database.
 */
export type MedroRole = 'web' | 'worker';

export interface AppConfig {
  readonly role: MedroRole;
  readonly nodeEnv: string;
  readonly port: number;
  readonly databaseUrl: string;
  readonly migrateUrl: string;
  /** The relay's own role — BYPASSRLS, and privileged on `outbox` alone. */
  readonly relayUrl: string;
  readonly redisUrl: string;
}

const DEFAULT_PORT = 8080;

export function readConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  const role = env.MEDRO_ROLE ?? 'web';
  if (role !== 'web' && role !== 'worker') {
    throw new Error(
      `MEDRO_ROLE must be "web" or "worker", not "${role}". It selects what ` +
        'this process runs; there is no third mode and no default that would ' +
        'silently start the wrong half of the system.',
    );
  }

  const databaseUrl = required(env, 'DATABASE_URL');
  const redisUrl = env.REDIS_URL ?? 'redis://localhost:6379';

  return {
    role,
    nodeEnv: env.NODE_ENV ?? 'development',
    port: Number(env.PORT ?? DEFAULT_PORT),
    databaseUrl,
    // Only the migration step uses this. It falls back to the app URL so a
    // fresh clone runs, but every deployed environment sets both because the
    // roles genuinely differ (TAD 3.9).
    migrateUrl: env.DATABASE_MIGRATE_URL ?? databaseUrl,
    relayUrl: env.DATABASE_RELAY_URL ?? databaseUrl,
    redisUrl,
  };
}

function required(env: NodeJS.ProcessEnv, key: string): string {
  const value = env[key];
  if (!value) throw new Error(`${key} is not set.`);
  return value;
}
