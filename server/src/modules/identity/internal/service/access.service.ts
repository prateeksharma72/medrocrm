import { Injectable } from '@nestjs/common';
import { and, eq, inArray, isNull, or, type SQL } from 'drizzle-orm';
import type { PgColumn } from 'drizzle-orm/pg-core';
import { TenantDb } from '../../../../shared-kernel/db/tenant-db.js';
import {
  ForbiddenError,
  HiddenFieldWriteError,
} from '../../../../shared-kernel/errors/problem.js';
import type { Uuid } from '../../../../shared-kernel/ids/uuidv7.js';
import {
  scopeFor,
  widest,
  type PermissionScope,
  type SecurityPrincipal,
} from '../../../../shared-kernel/security/principal.js';
import {
  appUser,
  fieldPermission,
  permission,
  role,
  rolePermission,
  userTerritory,
} from '../domain/identity.schema.js';

/**
 * The authorization model (TAD 2.5, FR-01.4).
 *
 * Three checks, always composed, never substituted for one another:
 *
 *   1. **Role permission** — does this principal hold the capability at all?
 *      A missing capability is 403 and the request stops here.
 *   2. **Record ACL** — a SQL predicate ANDed into every list query, and the
 *      same predicate re-checked on a single-record load. It is a predicate
 *      rather than a post-filter so that lists never over-fetch: filtering in
 *      the application would page over rows the user may not see, and the page
 *      counts would leak their existence.
 *   3. **Field mask** — applied at serialisation, so a hidden field is ABSENT
 *      from the payload rather than nulled, and rejected on write.
 *
 * A manager's "sees everything" is the same predicate at `all` scope. There is
 * deliberately no branch that skips the ACL, because a bypass is the thing that
 * eventually gets used by accident.
 */

/** What a record must expose for the ACL to be expressible against it. */
export interface OwnableColumns {
  readonly ownerId: PgColumn;
  /**
   * The owning user's team. Usually denormalised onto the record so the
   * predicate needs no join — a join to `app_user` on every list query would
   * be a correctness risk the first time someone forgot it.
   */
  readonly ownerTeamId?: PgColumn;
}

@Injectable()
export class AccessService {
  constructor(private readonly db: TenantDb) {}

  /**
   * Loads the full principal for an authenticated user.
   *
   * Collapses duplicate permission grants to the widest scope, so a role that
   * holds `lead.read` at both `own` and `team` ends up with `team` regardless
   * of row order (see `widest`).
   */
  async loadPrincipal(
    userId: Uuid,
    sessionId: Uuid,
  ): Promise<SecurityPrincipal | null> {
    return this.db.read('access.loadPrincipal', async ({ db }) => {
      const users = await db
        .select({
          id: appUser.id,
          tenantId: appUser.tenantId,
          roleId: appUser.roleId,
          roleKey: role.key,
          teamId: appUser.teamId,
          status: appUser.status,
          deletedAt: appUser.deletedAt,
        })
        .from(appUser)
        .innerJoin(role, eq(role.id, appUser.roleId))
        .where(eq(appUser.id, userId))
        .limit(1);

      const user = users[0];
      if (!user || user.deletedAt || user.status !== 'active') return null;

      const grants = await db
        .select({ key: permission.key, scope: rolePermission.scope })
        .from(rolePermission)
        .innerJoin(permission, eq(permission.id, rolePermission.permissionId))
        .where(eq(rolePermission.roleId, user.roleId));

      const permissions: Record<string, PermissionScope> = {};
      for (const grant of grants) {
        permissions[grant.key] = widest(
          permissions[grant.key],
          grant.scope as PermissionScope,
        );
      }

      const territories = await db
        .select({ territoryId: userTerritory.territoryId })
        .from(userTerritory)
        .where(eq(userTerritory.userId, userId));

      return {
        userId: user.id as Uuid,
        tenantId: user.tenantId as Uuid,
        roleId: user.roleId as Uuid,
        roleKey: user.roleKey,
        teamId: (user.teamId as Uuid | null) ?? null,
        territoryIds: territories.map((row) => row.territoryId as Uuid),
        permissions,
        sessionId,
      };
    });
  }

  /** Check 1. Throws 403 when the capability is not held at any scope. */
  requirePermission(principal: SecurityPrincipal, key: string): PermissionScope {
    const scope = scopeFor(principal, key);
    if (scope === null) {
      throw new ForbiddenError(
        `This role does not have permission to ${key.replace('.', ' ')}.`,
      );
    }
    return scope;
  }

  /**
   * Check 2, as SQL. The predicate to AND into a list query.
   *
   * Returns `undefined` for `all` scope — not a `TRUE` literal — so the caller
   * composes nothing rather than adding a no-op condition the planner has to
   * look at. `undefined` here means "no restriction", which is only ever
   * produced by an explicit `all` grant.
   */
  recordAclPredicate(
    principal: SecurityPrincipal,
    permissionKey: string,
    columns: OwnableColumns,
  ): SQL | undefined {
    const scope = this.requirePermission(principal, permissionKey);

    switch (scope) {
      case 'all':
        return undefined;

      case 'team': {
        // An unassigned record belongs to nobody yet: it is the queue everyone
        // at team scope is expected to work from (FR-02.11's "Unassigned" view),
        // and assignment can legitimately leave a record owner-less — every
        // candidate at their cap, or a rule that routes to a queue. Excluding
        // it hid a lead from the rep who had just created it.
        const unowned = isNull(columns.ownerId);

        // A rep with no team can still see their own records. Without this
        // branch the predicate would be `team_id = NULL`, which matches
        // nothing and would hide a user's own records from them.
        if (!principal.teamId) {
          return or(eq(columns.ownerId, principal.userId), unowned);
        }
        if (!columns.ownerTeamId) {
          // The object cannot express team ownership. Narrowing to `own` is the
          // safe direction: it shows too little rather than too much.
          return or(eq(columns.ownerId, principal.userId), unowned);
        }
        return or(
          eq(columns.ownerId, principal.userId),
          eq(columns.ownerTeamId, principal.teamId),
          unowned,
        );
      }

      case 'own':
      default:
        return eq(columns.ownerId, principal.userId);
    }
  }

  /**
   * Check 2, for a single record already loaded.
   *
   * The IDOR guard. A list query is protected by its predicate, but a fetch by
   * id has no predicate to forget — so every single-record load runs this, and
   * a record outside scope is refused.
   */
  assertRecordVisible(
    principal: SecurityPrincipal,
    permissionKey: string,
    record: { ownerId: string | null; ownerTeamId?: string | null; createdBy?: string | null },
  ): void {
    const scope = this.requirePermission(principal, permissionKey);
    if (scope === 'all') return;

    if (record.ownerId === principal.userId) return;

    // You can always see what you created. Round-robin routinely hands a new
    // lead to a colleague, and a rep who creates one and is then refused the
    // record has been given a dead end by their own action.
    if (record.createdBy && record.createdBy === principal.userId) return;

    // Unassigned: nobody owns it yet, so nobody is being shielded from anyone.
    // The list predicate above says the same thing, and the two must agree —
    // a record visible in a list that 403s when opened is worse than either.
    if (scope === 'team' && record.ownerId === null) return;

    if (
      scope === 'team' &&
      principal.teamId &&
      record.ownerTeamId &&
      record.ownerTeamId === principal.teamId
    ) {
      return;
    }

    // 403 and not 404. The record's existence is not the secret here — the
    // caller supplied its id — and a 404 would make a legitimate "you cannot
    // see this" indistinguishable from a typo, which makes support harder for
    // no security gain. Cross-TENANT access is a different matter and is
    // handled by RLS, which genuinely returns nothing.
    throw new ForbiddenError('This record belongs to another user.');
  }

  /**
   * Check 3. The set of fields this role may not see, and may not write.
   *
   * Cached per request by the caller; the table is small and read-mostly, and
   * a stale mask is a confidentiality bug, so it is not cached longer.
   */
  async fieldMaskFor(
    principal: SecurityPrincipal,
    objectType: string,
  ): Promise<FieldMask> {
    const rows = await this.db.read('access.fieldMask', async ({ db }) =>
      db
        .select({
          fieldKey: fieldPermission.fieldKey,
          visibility: fieldPermission.visibility,
        })
        .from(fieldPermission)
        .where(
          and(
            eq(fieldPermission.roleId, principal.roleId),
            eq(fieldPermission.objectType, objectType),
          ),
        ),
    );

    const hidden = new Set<string>();
    const readOnly = new Set<string>();
    for (const row of rows) {
      if (row.visibility === 'hidden') hidden.add(row.fieldKey);
      else readOnly.add(row.fieldKey);
    }

    return new FieldMask(hidden, readOnly);
  }

  /**
   * Every user id the principal may see records of, for the `in` form of the
   * ACL when a query cannot express ownership as a column comparison.
   */
  async visibleOwnerIds(principal: SecurityPrincipal): Promise<Uuid[]> {
    if (!principal.teamId) return [principal.userId];

    const rows = await this.db.read('access.teamMembers', async ({ db }) =>
      db
        .select({ id: appUser.id })
        .from(appUser)
        .where(
          and(
            eq(appUser.teamId, principal.teamId!),
            isNull(appUser.deletedAt),
          ),
        ),
    );

    const ids = rows.map((row) => row.id as Uuid);
    return ids.includes(principal.userId) ? ids : [...ids, principal.userId];
  }

  /** Convenience for building an `owner_id IN (...)` predicate. */
  ownerInPredicate(column: PgColumn, ownerIds: readonly Uuid[]): SQL {
    return inArray(column, ownerIds as Uuid[]);
  }
}

/**
 * A role's field restrictions for one object type (FR-01.4).
 *
 * The acceptance criterion is precise — "hidden field is absent from API
 * payload, not just UI" — so `apply` deletes keys rather than nulling them.
 * A null would confirm the field exists and merely say its value is unknown.
 */
export class FieldMask {
  constructor(
    private readonly hidden: ReadonlySet<string>,
    private readonly readOnly: ReadonlySet<string>,
  ) {}

  static empty(): FieldMask {
    return new FieldMask(new Set(), new Set());
  }

  isHidden(field: string): boolean {
    return this.hidden.has(field);
  }

  /** FR-01.4: visible but not editable for this role. */
  isReadOnly(field: string): boolean {
    return this.readOnly.has(field);
  }

  get hasRestrictions(): boolean {
    return this.hidden.size > 0 || this.readOnly.size > 0;
  }

  /** Strips hidden fields from a response object, including `cf.` entries. */
  apply<T extends Record<string, unknown>>(payload: T): Partial<T> {
    if (this.hidden.size === 0) return payload;

    const masked: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(payload)) {
      if (this.hidden.has(key)) continue;

      if (key === 'customFields' && value && typeof value === 'object') {
        masked[key] = Object.fromEntries(
          Object.entries(value as Record<string, unknown>).filter(
            ([cfKey]) => !this.hidden.has(`cf.${cfKey}`),
          ),
        );
        continue;
      }

      masked[key] = value;
    }
    return masked as Partial<T>;
  }

  /**
   * Rejects a write that names a hidden or read-only field.
   *
   * A hidden field raises `HiddenFieldWriteError`, which is 400 "Unknown field"
   * rather than 403 — a 403 would confirm the field exists, which is exactly
   * what hiding it is meant to prevent (TAD 2.5).
   */
  assertWritable(payload: Record<string, unknown>): void {
    for (const key of Object.keys(payload)) {
      if (key === 'customFields') {
        const custom = payload[key];
        if (custom && typeof custom === 'object') {
          for (const cfKey of Object.keys(custom as Record<string, unknown>)) {
            if (this.hidden.has(`cf.${cfKey}`)) {
              throw new HiddenFieldWriteError(`cf.${cfKey}`);
            }
            if (this.readOnly.has(`cf.${cfKey}`)) {
              throw new ForbiddenError(`Field cf.${cfKey} is read-only.`);
            }
          }
        }
        continue;
      }

      if (this.hidden.has(key)) throw new HiddenFieldWriteError(key);
      if (this.readOnly.has(key)) {
        throw new ForbiddenError(`Field ${key} is read-only.`);
      }
    }
  }
}
