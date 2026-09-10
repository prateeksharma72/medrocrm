import { readdir, readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from 'pg';

/**
 * The migration runner.
 *
 * Hand-written SQL is the artifact of record, not the Drizzle schema:
 * partitioning, RLS policies, partial and GIN indexes and grants have no
 * declarative equivalent, and those are exactly the parts that must be right.
 * drizzle-kit emits a draft; a human finishes it; this applies it.
 *
 * Rules it enforces:
 *  - Ordered by filename. `V<yyyyMMddHHmm>__<module>_<desc>.sql` sorts
 *    chronologically as plain text, which is why the timestamp leads.
 *  - Applied exactly once, recorded in `schema_migration`.
 *  - Checksummed. Editing a migration that has already run is the mistake this
 *    catches — with blue-green deploys two versions of the app run against one
 *    database, and a silently rewritten migration means environments diverge in
 *    ways nobody can reconstruct. Fix forward with a new file instead.
 *  - One advisory lock, so concurrent deploys do not both migrate.
 *
 * Runs as crm_migrate, which is the only role holding DDL rights (TAD 3.9).
 */
const MIGRATIONS_DIR = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../../../db/migrations',
);

/** Arbitrary but fixed: the lock key every deploy contends on. */
const ADVISORY_LOCK_KEY = 4_072_025_001;

interface MigrationFile {
  readonly name: string;
  readonly fullPath: string;
  readonly sql: string;
  readonly checksum: string;
}

async function collect(): Promise<MigrationFile[]> {
  const entries = await readdir(MIGRATIONS_DIR, {
    withFileTypes: true,
    recursive: true,
  });

  const files = entries.filter(
    (entry) => entry.isFile() && entry.name.endsWith('.sql'),
  );

  const migrations = await Promise.all(
    files.map(async (entry) => {
      const fullPath = path.join(entry.parentPath ?? entry.path, entry.name);
      const sql = await readFile(fullPath, 'utf8');
      return {
        name: entry.name,
        fullPath,
        sql,
        checksum: createHash('sha256').update(sql).digest('hex'),
      };
    }),
  );

  // Filename order, not directory order: migrations across modules must
  // interleave by time, because a later module's table may reference an
  // earlier one's.
  return migrations.sort((a, b) => a.name.localeCompare(b.name));
}

export async function migrate(connectionString: string): Promise<string[]> {
  const client = new Client({ connectionString, statement_timeout: 0 });
  await client.connect();
  const applied: string[] = [];

  try {
    await client.query(
      `CREATE TABLE IF NOT EXISTS schema_migration (
         name        text PRIMARY KEY,
         checksum    text NOT NULL,
         applied_at  timestamptz NOT NULL DEFAULT now(),
         duration_ms integer NOT NULL
       )`,
    );

    await client.query('SELECT pg_advisory_lock($1)', [ADVISORY_LOCK_KEY]);

    try {
      const { rows } = await client.query<{ name: string; checksum: string }>(
        'SELECT name, checksum FROM schema_migration',
      );
      const previous = new Map(rows.map((row) => [row.name, row.checksum]));

      for (const migration of await collect()) {
        const seen = previous.get(migration.name);

        if (seen) {
          if (seen !== migration.checksum) {
            throw new Error(
              `${migration.name} has changed since it was applied.\n` +
                'A shipped migration is immutable — two app versions run against ' +
                'this database during a blue-green deploy. Add a new migration ' +
                'instead of editing this one.',
            );
          }
          continue;
        }

        const startedAt = Date.now();
        // Each migration is one transaction: it applies completely or not at
        // all, and a failure never leaves half a schema behind.
        await client.query('BEGIN');
        try {
          await client.query(migration.sql);
          await client.query(
            `INSERT INTO schema_migration (name, checksum, duration_ms)
             VALUES ($1, $2, $3)`,
            [migration.name, migration.checksum, Date.now() - startedAt],
          );
          await client.query('COMMIT');
        } catch (error) {
          await client.query('ROLLBACK');
          throw new Error(
            `Migration ${migration.name} failed: ${
              error instanceof Error ? error.message : String(error)
            }`,
            { cause: error },
          );
        }

        applied.push(migration.name);
        console.log(`applied ${migration.name} (${Date.now() - startedAt}ms)`);
      }
    } finally {
      await client.query('SELECT pg_advisory_unlock($1)', [ADVISORY_LOCK_KEY]);
    }
  } finally {
    await client.end();
  }

  return applied;
}

// Entry point when run as `pnpm db:migrate`.
if (import.meta.url === `file://${process.argv[1]}`) {
  const url = process.env.DATABASE_MIGRATE_URL ?? process.env.DATABASE_URL;
  if (!url) {
    console.error('DATABASE_MIGRATE_URL (or DATABASE_URL) is not set.');
    process.exit(1);
  }

  migrate(url)
    .then((applied) => {
      console.log(
        applied.length === 0
          ? 'Schema is up to date.'
          : `Applied ${applied.length} migration(s).`,
      );
    })
    .catch((error: unknown) => {
      console.error(error instanceof Error ? error.message : error);
      process.exit(1);
    });
}
