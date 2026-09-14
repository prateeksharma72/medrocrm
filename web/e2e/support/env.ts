/** The local docker-compose stack (see CLAUDE.md "Local development"). Overridable per machine. */
export const API_ORIGIN = process.env.E2E_API_ORIGIN ?? 'http://127.0.0.1:8080';
export const WEB_ORIGIN = process.env.E2E_WEB_ORIGIN ?? 'http://127.0.0.1:5173';

const pgPort = process.env.MEDRO_PG_PORT ?? '55432';

export const SERVER_ENV: Record<string, string> = {
  NODE_ENV: 'development',
  PORT: '8080',
  DATABASE_URL: process.env.DATABASE_URL ?? `postgres://crm_app:crm_app@localhost:${pgPort}/medro_crm`,
  DATABASE_MIGRATE_URL: process.env.DATABASE_MIGRATE_URL ?? `postgres://crm_migrate:crm_migrate@localhost:${pgPort}/medro_crm`,
  DATABASE_RELAY_URL: process.env.DATABASE_RELAY_URL ?? `postgres://crm_relay:crm_relay@localhost:${pgPort}/medro_crm`,
  DEFAULT_TENANT_ID: '01900000-0000-7000-8000-000000000001',
  JWT_SECRET: process.env.JWT_SECRET ?? 'dev-only-insecure-secret-change-me-please-32b',
  REDIS_URL: process.env.REDIS_URL ?? 'redis://localhost:6379',
};

/** Demo tenant users from server/scripts/seed-demo.ts. */
export const DEMO_PASSWORD = 'Medro-Demo-2026!';
export const DEMO = {
  founder: { email: 'shami@demo.medro.local', name: 'Shami' },
  rep: { email: 'priya@demo.medro.local', name: 'Priya' },
  csm: { email: 'anita@demo.medro.local', name: 'Anita' },
} as const;
