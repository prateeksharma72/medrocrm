import type { Uuid } from '../ids/uuidv7.js';

/**
 * The authenticated caller (TAD 2.5).
 *
 * Lives in the shared kernel because every module authorises against it and
 * none of them owns it. It holds no business meaning — it is a set of
 * capabilities and the scopes they are held at, which is exactly what an
 * authorization decision needs and nothing more.
 *
 * The three checks of TAD 2.5 all read from this object:
 *   role permission → `can()`
 *   record ACL      → `scopeFor()`, turned into a SQL predicate
 *   field mask      → the role key, resolved against `field_permission`
 */

/**
 * How wide a capability is held.
 *
 * A manager's "sees everything" is `all` on the same permission a rep holds at
 * `own`. It is deliberately a widening of one predicate rather than a bypass,
 * so there is no code path that skips the ACL — the widest scope still goes
 * through it (TAD 2.5).
 */
export type PermissionScope = 'own' | 'team' | 'all';

const SCOPE_RANK: Record<PermissionScope, number> = { own: 0, team: 1, all: 2 };

export interface SecurityPrincipal {
  readonly userId: Uuid;
  readonly tenantId: Uuid;
  readonly roleId: Uuid;
  /** Stable machine key: super_admin, sales_manager, sales_rep, … */
  readonly roleKey: string;
  readonly teamId: Uuid | null;
  readonly territoryIds: readonly Uuid[];
  /** permission key → the widest scope this principal holds it at. */
  readonly permissions: Readonly<Record<string, PermissionScope>>;
  /** The session this request arrived on, so it can be revoked (FR-01.5). */
  readonly sessionId: Uuid;
}

/** Does the principal hold this capability at all, at any scope? */
export function can(principal: SecurityPrincipal, permission: string): boolean {
  return permission in principal.permissions;
}

/**
 * The scope a capability is held at, or null if it is not held.
 *
 * Callers must treat null and 'own' as different: null means "cannot do this at
 * all" (403), 'own' means "can do this to their own records" (a predicate).
 */
export function scopeFor(
  principal: SecurityPrincipal,
  permission: string,
): PermissionScope | null {
  return principal.permissions[permission] ?? null;
}

/** True when the principal holds `permission` at `required` scope or wider. */
export function hasScope(
  principal: SecurityPrincipal,
  permission: string,
  required: PermissionScope,
): boolean {
  const held = scopeFor(principal, permission);
  return held !== null && SCOPE_RANK[held] >= SCOPE_RANK[required];
}

/**
 * Collapses duplicate grants to the widest.
 *
 * A role can hold the same permission through more than one row — today
 * because the seed grants read at `team` and write at `own`, tomorrow because
 * an admin adds an override. Taking the widest is the only answer that does not
 * depend on row order.
 */
export function widest(
  a: PermissionScope | undefined,
  b: PermissionScope,
): PermissionScope {
  if (!a) return b;
  return SCOPE_RANK[a] >= SCOPE_RANK[b] ? a : b;
}
