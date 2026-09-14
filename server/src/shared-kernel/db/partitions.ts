import type { PoolClient } from 'pg';

/**
 * Monthly range partition maintenance (TAD 3.1).
 *
 * Two tables are partitioned by month — `activity` and `audit_event` — and both
 * have the same two operational needs: partitions must exist *before* the month
 * they cover, and old ones are dropped rather than deleted.
 *
 * The failure mode this exists to prevent is specific and nasty. An INSERT with
 * no matching partition is an error, not a silently created one, so a database
 * that rolls into a month nobody provisioned stops accepting activity at
 * midnight on the 1st. It is a cron problem presenting as a total outage of the
 * timeline, at the worst possible moment for diagnosing it.
 *
 * So there are two guards, not one: a job that keeps three months ahead, and a
 * startup check that refuses to boot when the current month is missing. The
 * check is the important one — a scheduler that stopped running is exactly the
 * scenario where the job cannot save us, and a boot failure with a readable
 * message beats 500s on every logged call.
 *
 * These functions take a raw client because they are DDL: they run outside a
 * tenant scope (partitions are not tenant-specific) and must not be routed
 * through the tenant-scoped repository, which would be a lie about what they
 * touch.
 */
export interface PartitionPlan {
  readonly table: string;
  /** How many months ahead to keep provisioned. */
  readonly monthsAhead: number;
}

export interface PartitionResult {
  readonly created: string[];
  readonly existing: string[];
}

/**
 * Creates any missing partitions from the current month to `monthsAhead`.
 *
 * `CREATE TABLE IF NOT EXISTS` rather than a catalogue query and a branch: two
 * workers running the sweep at once would otherwise race between the check and
 * the create, and this way the loser simply does nothing.
 */
export async function ensureMonthlyPartitions(
  client: PoolClient,
  plan: PartitionPlan,
): Promise<PartitionResult> {
  assertSafeIdentifier(plan.table);

  const created: string[] = [];
  const existing: string[] = [];

  for (let offset = 0; offset <= plan.monthsAhead; offset += 1) {
    const { name, from, to } = monthFor(plan.table, offset);

    const before = await partitionExists(client, name, plan.table);
    // The bounds are interpolated, not bound.
    //
    // `FOR VALUES` is part of the DDL grammar rather than an expression, so
    // PostgreSQL rejects a parameter there outright ("bind message supplies 2
    // parameters, but prepared statement requires 0"). Both values are
    // generated here from the clock in `YYYY-MM-DD` form and never come from a
    // request, and the assertion above has already constrained the identifier.
    await client.query(
      `CREATE TABLE IF NOT EXISTS ${name}
         PARTITION OF ${plan.table} FOR VALUES FROM ('${from}') TO ('${to}')`,
    );

    (before ? existing : created).push(name);
  }

  return { created, existing };
}

/**
 * Whether the partition covering *now* exists.
 *
 * What the boot check asks. Deliberately narrow: a missing future partition is
 * a job that needs attention, but a missing current one means the next write
 * fails.
 */
export async function currentPartitionExists(
  client: PoolClient,
  table: string,
): Promise<boolean> {
  assertSafeIdentifier(table);
  return partitionExists(client, monthFor(table, 0).name, table);
}

/**
 * Drops partitions whose whole range is older than `keepMonths`.
 *
 * A DROP, not a DELETE: removing three years of audit rows with a DELETE would
 * take a maintenance window and leave the table bloated, while dropping the
 * partition is instant and returns the disk. This is the reason `audit_event`
 * is partitioned at all, given it is never updated.
 *
 * Returns the names dropped so the caller can log exactly what left the system
 * — for `audit_event` that is itself a compliance-relevant fact (FR-14.1).
 */
export async function dropPartitionsOlderThan(
  client: PoolClient,
  table: string,
  keepMonths: number,
): Promise<string[]> {
  assertSafeIdentifier(table);

  const cutoff = new Date();
  cutoff.setUTCDate(1);
  cutoff.setUTCHours(0, 0, 0, 0);
  cutoff.setUTCMonth(cutoff.getUTCMonth() - keepMonths);

  // The catalogue, not a name pattern: a partition whose name does not follow
  // the convention still holds rows, and guessing from names would silently
  // skip it. `pg_get_expr` gives the actual bound.
  const partitions = await client.query<{ name: string; bound: string }>(
    `SELECT c.relname AS name,
            pg_get_expr(c.relpartbound, c.oid) AS bound
       FROM pg_class parent
       JOIN pg_inherits i ON i.inhparent = parent.oid
       JOIN pg_class c ON c.oid = i.inhrelid
      WHERE parent.relname = $1`,
    [table],
  );

  const dropped: string[] = [];

  for (const partition of partitions.rows) {
    const upperBound = upperBoundOf(partition.bound);
    if (!upperBound) continue;
    // The whole partition must be older than the cutoff. A partition that
    // straddles it still holds rows we are required to keep.
    if (upperBound.getTime() > cutoff.getTime()) continue;

    assertSafeIdentifier(partition.name);
    await client.query(`DROP TABLE IF EXISTS ${partition.name}`);
    dropped.push(partition.name);
  }

  return dropped;
}

function monthFor(
  table: string,
  offset: number,
): { name: string; from: string; to: string } {
  const start = new Date();
  start.setUTCDate(1);
  start.setUTCHours(0, 0, 0, 0);
  start.setUTCMonth(start.getUTCMonth() + offset);

  const end = new Date(start);
  end.setUTCMonth(end.getUTCMonth() + 1);

  const stamp = `${start.getUTCFullYear()}_${String(start.getUTCMonth() + 1).padStart(2, '0')}`;

  return {
    name: `${table}_${stamp}`,
    from: start.toISOString().slice(0, 10),
    to: end.toISOString().slice(0, 10),
  };
}

/**
 * Whether `name` is ATTACHED to `parent` — not merely whether a table of that
 * name exists.
 *
 * `ALTER TABLE ... DETACH PARTITION` leaves the table behind as an ordinary
 * one. A check on `pg_class` alone would therefore say "yes" about a table that
 * no longer receives a single row, which is precisely the state the boot guard
 * exists to catch.
 */
async function partitionExists(
  client: PoolClient,
  name: string,
  parent?: string,
): Promise<boolean> {
  if (!parent) {
    const result = await client.query(
      `SELECT 1 FROM pg_class WHERE relname = $1 AND relkind IN ('r', 'p')`,
      [name],
    );
    return (result.rowCount ?? 0) > 0;
  }

  const result = await client.query(
    `SELECT 1
       FROM pg_inherits i
       JOIN pg_class child ON child.oid = i.inhrelid
       JOIN pg_class parent ON parent.oid = i.inhparent
      WHERE child.relname = $1 AND parent.relname = $2`,
    [name, parent],
  );
  return (result.rowCount ?? 0) > 0;
}

/**
 * The upper bound of a partition, from what `pg_get_expr` actually returns.
 *
 * For a `timestamptz` key that is
 * `FOR VALUES FROM ('2026-09-01 00:00:00+00') TO ('2026-10-01 00:00:00+00')` —
 * a full timestamp, not the bare date the DDL was written with. Appending
 * `T00:00:00Z` to that produces an Invalid Date, which this function used to
 * report as "cannot parse" and the caller treated as "do not drop". Retention
 * would therefore have run forever without ever dropping anything, and the
 * three-year rule in FR-14.1 would have been quietly unenforced.
 *
 * So: parse what is there, and fall back to the date-only form.
 */
function upperBoundOf(bound: string): Date | null {
  const match = /TO \('([^']+)'/.exec(bound);
  if (!match?.[1]) return null;

  const raw = match[1].trim();

  // Three shapes have to survive this:
  //   `2019-02-01`                  — a date-only key
  //   `2019-02-01 00:00:00+00`      — what PostgreSQL prints for timestamptz
  //   `2019-02-01 00:00:00+05:30`   — the same, away from UTC
  //
  // The middle one is the trap. A space instead of `T` makes it non-ISO, and
  // `+00` without minutes is not a valid offset either — `new Date()` returns
  // Invalid Date for it, which this function reported as "cannot parse" and the
  // caller read as "do not drop". Retention would have run forever, dropping
  // nothing, and FR-14.1's three-year rule would have been quietly unenforced.
  const iso = raw.includes(' ')
    ? raw.replace(' ', 'T').replace(/([+-]\d{2})$/, '$1:00')
    : `${raw}T00:00:00Z`;

  const parsed = new Date(iso);
  return Number.isNaN(parsed.getTime()) ? null : parsed;
}

/**
 * Table names reach this module from our own code, never from a request — but
 * they are interpolated into DDL, which cannot take a parameter. The assertion
 * is what makes that interpolation safe to read rather than something a
 * reviewer has to reason about.
 */
function assertSafeIdentifier(identifier: string): void {
  if (!/^[a-z_][a-z0-9_]{0,62}$/.test(identifier)) {
    throw new Error(`"${identifier}" is not a safe table identifier.`);
  }
}
