import { Injectable } from '@nestjs/common';
import { sql } from 'drizzle-orm';
import type { TenantTransaction } from '../db/tenant-db.js';
import { newId } from '../ids/uuidv7.js';

/**
 * Append-only audit writes (FR-14.1, TAD 2.11).
 *
 * **Why this is in the shared kernel and not the `audit` module.**
 *
 * TAD 3.3 assigns `audit_event` to the `audit` module, and reading, searching
 * and retention will live there. The *writer* cannot: FR-14.1 requires the
 * entry to be as durable as the change it records, which means it must commit
 * in the same transaction. Routing it through a domain event and a consumer
 * would make the audit trail eventually consistent, and an audit entry that can
 * be lost while the change survives is not an audit trail — it is a log.
 *
 * So this follows the outbox publisher's pattern exactly: it takes the caller's
 * transaction, and there is no overload that opens its own. `audit_event` is
 * infrastructure every module writes and none owns, which is the same reason
 * `outbox` lives here.
 *
 * The table has no UPDATE or DELETE grant for `crm_app` (migration 0001), so
 * "cannot be edited or deleted via any API" is enforced by the database and not
 * by anyone remembering. This class only ever inserts.
 */
export type AuditAction =
  | 'create'
  | 'update'
  | 'delete'
  | 'merge'
  | 'export'
  | 'import'
  | 'rollback'
  | 'login'
  | 'permission';

export interface AuditEntry {
  readonly action: AuditAction;
  readonly objectType: string;
  readonly objectId: string | null;
  /** State before the change; omit on create. */
  readonly before?: Record<string, unknown> | null;
  /** State after the change; omit on delete. */
  readonly after?: Record<string, unknown> | null;
  readonly ip?: string | null;
}

/** Never audited, in either direction. */
const REDACTED_KEYS = new Set([
  'password',
  'passwordHash',
  'password_hash',
  'refreshToken',
  'refresh_token',
  'refreshTokenHash',
  'accessToken',
  'tokenHash',
  'token_hash',
  'secret',
]);

@Injectable()
export class AuditWriter {
  /**
   * Writes one entry inside the caller's transaction.
   *
   * The actor and tenant come from the ambient tenant context rather than from
   * the caller, so an audit entry cannot be attributed to the wrong user by
   * passing the wrong argument. A system job has a null actor, which is exactly
   * what "the system did it" should look like.
   */
  async write(tx: TenantTransaction, entry: AuditEntry): Promise<void> {
    const { tenantId, userId } = tx.context;

    // Raw SQL rather than Drizzle: `audit_event` is partitioned and the app
    // role holds INSERT and SELECT only, so there is no update path to model
    // and nothing to gain from a typed table object here.
    await tx.client.query(
      `INSERT INTO audit_event
         (id, tenant_id, actor_id, action, object_type, object_id, before, after, ip)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
      [
        newId(),
        tenantId,
        userId,
        entry.action,
        entry.objectType,
        entry.objectId,
        entry.before ? JSON.stringify(redact(entry.before)) : null,
        entry.after ? JSON.stringify(redact(entry.after)) : null,
        entry.ip ?? null,
      ],
    );
  }

  /**
   * Audits a field-level change, recording only what actually differs.
   *
   * Storing the whole record twice on every update would make the audit table
   * grow with record size rather than with change size, and would bury the one
   * changed field among forty unchanged ones — which is the question the log
   * exists to answer ("changing a deal amount produces an audit entry with old
   * and new value").
   */
  async writeDiff(
    tx: TenantTransaction,
    params: {
      objectType: string;
      objectId: string;
      before: Record<string, unknown>;
      after: Record<string, unknown>;
      ip?: string | null;
    },
  ): Promise<boolean> {
    const changedBefore: Record<string, unknown> = {};
    const changedAfter: Record<string, unknown> = {};

    for (const key of new Set([
      ...Object.keys(params.before),
      ...Object.keys(params.after),
    ])) {
      const from = params.before[key];
      const to = params.after[key];
      if (!equal(from, to)) {
        changedBefore[key] = from;
        changedAfter[key] = to;
      }
    }

    // A no-op update writes no audit entry. An entry saying nothing changed is
    // noise that makes the real ones harder to find.
    if (Object.keys(changedAfter).length === 0) return false;

    await this.write(tx, {
      action: 'update',
      objectType: params.objectType,
      objectId: params.objectId,
      before: changedBefore,
      after: changedAfter,
      ...(params.ip !== undefined ? { ip: params.ip } : {}),
    });

    return true;
  }
}

function redact(payload: Record<string, unknown>): Record<string, unknown> {
  const safe: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(payload)) {
    if (REDACTED_KEYS.has(key)) {
      // Recorded as present-but-redacted rather than omitted, so the log still
      // shows that a credential changed without carrying the credential.
      safe[key] = '[redacted]';
      continue;
    }
    safe[key] =
      value instanceof Date
        ? value.toISOString()
        : (value as unknown);
  }
  return safe;
}

function equal(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (a instanceof Date && b instanceof Date) return a.getTime() === b.getTime();
  if (a === null || b === null || a === undefined || b === undefined) return false;
  if (typeof a === 'object' && typeof b === 'object') {
    return JSON.stringify(a) === JSON.stringify(b);
  }
  return false;
}

/** Exported for the audit module's future reader; keeps the column list in one place. */
export const AUDIT_COLUMNS = sql`id, tenant_id, actor_id, action, object_type, object_id, before, after, ip, at`;
