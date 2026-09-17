import { PostgreSqlContainer, type StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import { RedisContainer, type StartedRedisContainer } from '@testcontainers/redis';
import { Client } from 'pg';
import type { TestProject } from 'vitest/node';
import { migrate } from '../../src/bootstrap/migrate.js';

/**
 * Real PostgreSQL and real Redis for the integration suite.
 *
 * Not a mock and not an in-memory substitute, because the three properties
 * these tests exist to prove — RLS enforcement, SKIP LOCKED batching, and
 * unique-constraint idempotency — are behaviours of the actual database. A fake
 * would pass while the production path was broken, which is worse than no test.
 *
 * The containers start once for the whole project (fileParallelism is off) and
 * the schema is created by the real migration runner, so the suite also checks
 * that migration 0001 applies cleanly to an empty database.
 */
let postgres: StartedPostgreSqlContainer | undefined;
let redis: StartedRedisContainer | undefined;

export default async function setup(project: TestProject): Promise<() => Promise<void>> {
  // CI runs Postgres and Redis as service containers and hands their URLs in.
  // Same bootstrap and migrations as the Testcontainers path — only who
  // started the database differs. The database must be empty.
  const externalPostgres = process.env.TEST_POSTGRES_SUPERUSER_URL;
  const externalRedis = process.env.TEST_REDIS_URL;
  if (externalPostgres && externalRedis) {
    await bootstrapRoles(externalPostgres);
    const migrateUrl = withCredentials(externalPostgres, 'crm_migrate', 'crm_migrate');
    await migrate(migrateUrl);
    project.provide('containersAvailable', true);
    project.provide('databaseUrl', withCredentials(externalPostgres, 'crm_app', 'crm_app'));
    project.provide('migrateUrl', migrateUrl);
    project.provide('superuserUrl', externalPostgres);
    project.provide('relayUrl', withCredentials(externalPostgres, 'crm_relay', 'crm_relay'));
    project.provide('redisUrl', externalRedis);
    return async () => undefined;
  }

  if (!(await dockerAvailable())) {
    // On a developer machine with no Docker, skip loudly but do not fail the
    // run — the unit suite still gives useful signal.
    //
    // In CI this is a hard failure instead. A green build that quietly ran none
    // of the tenancy or idempotency tests is worse than a red one, because it
    // looks like proof and is not.
    if (process.env.CI) {
      throw new Error(
        'No container runtime. The integration suite is required in CI: it is ' +
          'the only thing that proves RLS, SKIP LOCKED batching and consumer ' +
          'idempotency actually work.',
      );
    }

    console.warn(
      '\n  Integration tests skipped: no Docker daemon found.\n' +
        '  These cover tenant isolation (RLS), the outbox relay and consumer\n' +
        '  idempotency against a real PostgreSQL and Redis. Start Docker\n' +
        '  Desktop and re-run `pnpm --filter @medro/server test:integration`.\n',
    );
    project.provide('containersAvailable', false);
    project.provide('databaseUrl', '');
    project.provide('migrateUrl', '');
    project.provide('superuserUrl', '');
    project.provide('relayUrl', '');
    project.provide('redisUrl', '');
    return async () => undefined;
  }

  postgres = await new PostgreSqlContainer('postgres:16-alpine')
    .withDatabase('medro_crm')
    .withUsername('postgres')
    .withPassword('postgres')
    .start();

  redis = await new RedisContainer('redis:7-alpine').start();

  const superuserUrl = postgres.getConnectionUri();
  await bootstrapRoles(superuserUrl);

  // The migrate role owns the schema, exactly as in a deployed environment.
  const migrateUrl = withCredentials(superuserUrl, 'crm_migrate', 'crm_migrate');
  await migrate(migrateUrl);

  // And the app role is what the tests connect as — non-owner, RLS-subject.
  const appUrl = withCredentials(superuserUrl, 'crm_app', 'crm_app');

  project.provide('containersAvailable', true);
  project.provide('databaseUrl', appUrl);
  project.provide('migrateUrl', migrateUrl);
  // Seeding `tenant` needs a superuser, and that is not a workaround.
  //
  // `tenant` is FORCE ROW LEVEL SECURITY with a policy keyed on
  // `app.tenant_id`, so outside a tenant scope the policy is unsatisfiable —
  // by crm_app AND by crm_migrate, which owns the table. That is the point of
  // FORCE: the owner is not exempt. Deliberately NOT granting crm_migrate
  // BYPASSRLS keeps that property observable, and the tenancy suite asserts it
  // directly. Only a superuser, which no application role is, can seed the
  // root row.
  project.provide('superuserUrl', superuserUrl);
  project.provide('relayUrl', withCredentials(superuserUrl, 'crm_relay', 'crm_relay'));
  project.provide('redisUrl', redis.getConnectionUrl());

  return async () => {
    await redis?.stop();
    await postgres?.stop();
  };
}

/**
 * Creates the two roles the way infra/local/postgres-init does. The extensions
 * are left to the migration, so this suite covers that path too.
 */
async function bootstrapRoles(superuserUrl: string): Promise<void> {
  const client = new Client({ connectionString: superuserUrl });
  await client.connect();
  try {
    await client.query(`CREATE ROLE crm_migrate LOGIN PASSWORD 'crm_migrate'`);
    await client.query(`CREATE ROLE crm_app LOGIN PASSWORD 'crm_app'`);
    // The relay's role. BYPASSRLS because draining the outbox is cross-tenant
    // by nature; the migration then grants it `outbox` and nothing else, so the
    // bypass reaches exactly one table (ADR-03).
    await client.query(
      `CREATE ROLE crm_relay LOGIN PASSWORD 'crm_relay' BYPASSRLS`,
    );
    await client.query('GRANT USAGE ON SCHEMA public TO crm_relay');
    // The search functions' owner (FR-12.1): BYPASSRLS so `@@` can use its GIN
    // index; the migration grants it SELECT on the searchable tables only.
    await client.query('CREATE ROLE crm_search NOLOGIN BYPASSRLS');
    await client.query('GRANT USAGE, CREATE ON SCHEMA public TO crm_search');
    await client.query('GRANT crm_search TO crm_migrate');
    await client.query('GRANT ALL ON SCHEMA public TO crm_migrate');
    await client.query('GRANT USAGE ON SCHEMA public TO crm_app');
    // CREATE on the database, not just the schema: pg_trgm, citext and
    // btree_gin are trusted extensions, so crm_migrate may install them without
    // being a superuser — but only with this privilege. Same grant as
    // infra/local/postgres-init, and the reason this suite catches its absence.
    await client.query(
      `DO $$ BEGIN
         EXECUTE format('GRANT CREATE ON DATABASE %I TO crm_migrate', current_database());
       END $$`,
    );
    await client.query(
      `ALTER DEFAULT PRIVILEGES FOR ROLE crm_migrate IN SCHEMA public
         GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO crm_app`,
    );
    await client.query(
      `ALTER DEFAULT PRIVILEGES FOR ROLE crm_migrate IN SCHEMA public
         GRANT USAGE, SELECT ON SEQUENCES TO crm_app`,
    );
  } finally {
    await client.end();
  }
}

function withCredentials(url: string, user: string, password: string): string {
  const parsed = new URL(url);
  parsed.username = user;
  parsed.password = password;
  return parsed.toString();
}

/**
 * Probes for a usable container runtime without starting anything. Testcontainers
 * exposes its own strategy resolution, so this asks the same question the
 * containers themselves would, rather than shelling out to `docker`.
 */
async function dockerAvailable(): Promise<boolean> {
  try {
    const { getContainerRuntimeClient } = await import(
      'testcontainers/build/container-runtime/clients/client.js'
    );
    await getContainerRuntimeClient();
    return true;
  } catch {
    return false;
  }
}

declare module 'vitest' {
  interface ProvidedContext {
    containersAvailable: boolean;
    databaseUrl: string;
    migrateUrl: string;
    superuserUrl: string;
    relayUrl: string;
    redisUrl: string;
  }
}
