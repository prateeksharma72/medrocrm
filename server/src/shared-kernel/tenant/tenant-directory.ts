import type { Uuid } from '../ids/uuidv7.js';

/**
 * The tenants a background job should sweep.
 *
 * **Why this exists at all.** A scheduled job has no request and therefore no
 * tenant scope, but every business table is FORCE RLS with a policy keyed on
 * `app.tenant_id` (ADR-05). Outside a scope that policy evaluates to NULL, so
 * `crm_app` sees *zero rows* — not an error, not a warning, simply nothing.
 *
 * A sweep written as "read across tenants, then process each" therefore reads
 * nothing and reports success, and the job it was meant to do silently never
 * happens. That is exactly what was wrong with every sweep in this codebase
 * until Day 4: SLA breaches never fired, nurtured leads never reopened,
 * renewals never opened a deal. Each one had tests, and each test called the
 * inner method inside a tenant scope, so the hole was invisible.
 *
 * The fix is to invert it: enumerate the tenants FIRST, then open a real scope
 * for each and query normally. That way a sweep uses the same RLS-protected
 * path a request does, and a sweep that can see nothing is impossible rather
 * than quiet.
 *
 * **Why it is configuration rather than a query.** `tenant` is itself FORCE RLS
 * with the same policy — deliberately, because tenant provisioning is a
 * superuser operation (FRD 2.4: v1 serves Medro only). Reading the list from
 * the database would need either a privilege we have decided not to grant or a
 * second bypass role, and CLAUDE.md is explicit that `crm_relay`'s bypass stays
 * bounded to `outbox`.
 *
 * Phase 3's multi-tenant story replaces the constructor argument and nothing
 * else: every caller already iterates.
 */
export class TenantDirectory {
  private readonly tenantIds: readonly Uuid[];

  constructor(tenantIds: readonly Uuid[]) {
    if (tenantIds.length === 0) {
      throw new Error(
        'TenantDirectory needs at least one tenant. A worker with no tenants ' +
          'would run every sweep against nothing and report success.',
      );
    }
    this.tenantIds = [...new Set(tenantIds)];
  }

  all(): readonly Uuid[] {
    return this.tenantIds;
  }
}

/** DI token — the kernel builds it from config in the composition root. */
export const TENANT_DIRECTORY = Symbol.for('medro.tenant.directory');
