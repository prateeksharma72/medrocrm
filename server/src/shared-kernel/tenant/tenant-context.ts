import { AsyncLocalStorage } from 'node:async_hooks';
import { MissingTenantContextError } from '../errors/problem.js';
import type { Uuid } from '../ids/uuidv7.js';

/**
 * Ambient tenant scope (TAD 2.3, ADR-05).
 *
 * The Spring design put tenant_id in a request-scoped bean and let a Hibernate
 * filter apply it. AsyncLocalStorage is the Node equivalent: the store follows
 * the async call chain, so a service five awaits deep sees the same tenant
 * without it being threaded through every signature — and, more importantly,
 * without anyone being able to *forget* to thread it through.
 *
 * Two ways in, and only two:
 *  - `runInTenantContext` — HTTP requests, from the JWT (see tenant.middleware).
 *  - `runAsSystem`        — background jobs, which name the tenant they are
 *                           processing for. A job still has a tenant; it just
 *                           has no human actor.
 *
 * Anything that reaches the database outside both throws. That is the whole
 * point: there must be no code path that queries without a tenant.
 */
export interface TenantContext {
  readonly tenantId: Uuid;
  /** The authenticated user, or null for a system/scheduler task. */
  readonly userId: Uuid | null;
  /** Ties logs, traces and the event causation chain together. */
  readonly correlationId: Uuid;
  /** Names the job or entry point, for error messages and logs. */
  readonly source: string;
}

const storage = new AsyncLocalStorage<TenantContext>();

export function runInTenantContext<T>(
  context: TenantContext,
  fn: () => T,
): T {
  return storage.run(context, fn);
}

/**
 * Runs work for a tenant with no human actor — outbox relay, SLA timers,
 * nightly rollups (TAD 2.10). Audit rows written under this have a null actor,
 * which is exactly what "the system did it" should look like.
 */
export function runAsSystem<T>(
  tenantId: Uuid,
  source: string,
  correlationId: Uuid,
  fn: () => T,
): T {
  return storage.run(
    { tenantId, userId: null, correlationId, source },
    fn,
  );
}

/** The current context, or undefined outside one. Prefer `requireTenant`. */
export function currentContext(): TenantContext | undefined {
  return storage.getStore();
}

/**
 * The current context, or a thrown error naming the operation that tried to
 * run unscoped. Called by the database wrapper before every statement.
 */
export function requireTenantContext(operation: string): TenantContext {
  const context = storage.getStore();
  if (!context) throw new MissingTenantContextError(operation);
  return context;
}

export function currentTenantId(operation: string): Uuid {
  return requireTenantContext(operation).tenantId;
}
