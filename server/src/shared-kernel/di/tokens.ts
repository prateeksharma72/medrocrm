/**
 * Injection tokens for the infrastructure every module shares.
 *
 * They live in the shared kernel rather than in `bootstrap` because a feature
 * module may not import the composition root — `bootstrap` imports modules, and
 * a token defined there would invert that. `eslint-plugin-boundaries` enforces
 * it, and correctly: a module reaching into the composition root is how a
 * modular monolith quietly becomes a ball of mud.
 *
 * `TenantDb` and the other shared-kernel classes are their own tokens; only the
 * things with no class of ours to name need a symbol.
 */

/** The shared ioredis connection: cache, locks, rate limits and BullMQ. */
export const REDIS = Symbol('REDIS');

/**
 * The tenant-scoped database bound to the relay's role.
 *
 * Distinct from the default `TenantDb` because it connects as `crm_relay`,
 * which carries BYPASSRLS and is granted `outbox` alone (ADR-03). Nothing
 * outside the relay should ask for it.
 */
export const RELAY_DB = Symbol('RELAY_DB');

/**
 * A pool bound to the DDL role (`crm_migrate`).
 *
 * Used by exactly one thing: monthly partition maintenance. Creating a
 * partition is DDL, and `crm_app` deliberately holds no CREATE on the schema —
 * so a maintenance job running as the app role fails with "permission denied
 * for schema public" the first time it has real work to do.
 *
 * In deployed environments pg_partman owns this (TAD 3.1) and the job is a
 * safety net. Locally it is the only thing that creates next month's partition,
 * which is why it needs the role that can.
 */
export const MIGRATE_POOL = Symbol('MIGRATE_POOL');
