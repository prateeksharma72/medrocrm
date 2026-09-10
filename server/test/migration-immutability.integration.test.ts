import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Client } from 'pg';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { migrate } from '../src/bootstrap/migrate.js';

/**
 * A shipped migration is immutable, and the runner refuses to start if one has
 * been edited.
 *
 * This matters because of blue-green deploys: two versions of the application
 * run against one database during a cutover. If someone edits a migration that
 * has already run, the environments that applied the old text and the ones that
 * applied the new text diverge silently, and no artifact records which is which.
 * Failing loudly at startup is the only cheap way to catch it — a rewritten
 * migration is otherwise invisible until something unrelated breaks weeks later.
 *
 * The suite writes real .sql files to a temp directory and really rewrites one,
 * rather than tampering with the recorded checksum, because the failure being
 * guarded against is an edited *file*. It uses its own history table so it
 * cannot disturb the schema the rest of the integration suite depends on.
 */
describe.runIf(inject('containersAvailable'))(
  'migration immutability',
  () => {
    let dir: string;
    const historyTable = 'schema_migration_immutability_test';
    const first = 'V202601010900__test_first.sql';
    const second = 'V202601010901__test_second.sql';

    beforeAll(async () => {
      dir = await mkdtemp(path.join(tmpdir(), 'medro-migrations-'));
      await writeFile(
        path.join(dir, first),
        'CREATE TABLE immutability_probe (id integer PRIMARY KEY);\n',
        'utf8',
      );
    });

    afterAll(async () => {
      const admin = new Client({ connectionString: inject('migrateUrl') });
      await admin.connect();
      await admin.query('DROP TABLE IF EXISTS immutability_probe');
      await admin.query('DROP TABLE IF EXISTS immutability_probe_two');
      await admin.query(`DROP TABLE IF EXISTS ${historyTable}`);
      await admin.end();
      await rm(dir, { recursive: true, force: true });
    });

    it('applies a new migration once and records its checksum', async () => {
      expect(await run()).toEqual([first]);
      // Second run is a no-op: applied exactly once, not once per boot.
      expect(await run()).toEqual([]);
    });

    it('refuses to run when an already-applied migration has been edited', async () => {
      await writeFile(
        path.join(dir, first),
        'CREATE TABLE immutability_probe (id integer PRIMARY KEY, extra text);\n',
        'utf8',
      );

      await expect(run()).rejects.toThrow(
        /V202601010900__test_first\.sql has changed since it was applied/,
      );
    });

    it('names blue-green as the reason, so the fix is obvious from the message', async () => {
      await expect(run()).rejects.toThrow(
        /A shipped migration is immutable.*Add a new migration instead/s,
      );
    });

    it('refuses before applying anything else, so the schema does not half-advance', async () => {
      // A brand-new migration sitting behind the edited one must NOT be applied
      // while the database is in a state nobody can reconstruct.
      await writeFile(
        path.join(dir, second),
        'CREATE TABLE immutability_probe_two (id integer PRIMARY KEY);\n',
        'utf8',
      );

      await expect(run()).rejects.toThrow(/has changed since it was applied/);
      expect(await tableExists('immutability_probe_two')).toBe(false);
    });

    it('runs again once the edit is reverted, proving the check is the checksum and nothing else', async () => {
      await writeFile(
        path.join(dir, first),
        'CREATE TABLE immutability_probe (id integer PRIMARY KEY);\n',
        'utf8',
      );

      expect(await run()).toEqual([second]);
      expect(await tableExists('immutability_probe_two')).toBe(true);
    });

    function run(): Promise<string[]> {
      return migrate(inject('migrateUrl'), { dir, historyTable });
    }

    async function tableExists(name: string): Promise<boolean> {
      const admin = new Client({ connectionString: inject('migrateUrl') });
      await admin.connect();
      try {
        const { rowCount } = await admin.query(
          'SELECT 1 FROM pg_class WHERE relname = $1',
          [name],
        );
        return rowCount === 1;
      } finally {
        await admin.end();
      }
    }
  },
);
