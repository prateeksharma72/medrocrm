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
    await client.query('GRANT ALL ON SCHEMA public TO crm_migrate');
    await client.query('GRANT USAGE ON SCHEMA public TO crm_app');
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
    redisUrl: string;
  }
}
