import { Injectable } from '@nestjs/common';
import { TenantDb } from '../../../../shared-kernel/db/tenant-db.js';
import { encodeCursor, decodeCursor } from '../../../../shared-kernel/query/list-query.js';
import type { SecurityPrincipal } from '../../../../shared-kernel/security/principal.js';
import { AccessService } from '../../../identity/index.js';

/**
 * Reading the audit trail (FR-14.1, FR-14.2).
 *
 * The *writer* lives in the shared kernel, not here, and that split is
 * deliberate (recorded on Day 2): an audit entry must be as durable as the
 * change it records, so it commits in the caller's transaction. Reading has no
 * such constraint, and TAD 3.3 puts it in this module.
 *
 * **Keyset pagination on `(at, id)`.** `audit_event` is partitioned by month
 * and is the largest table in the system after `activity`; an OFFSET page would
 * make PostgreSQL walk and discard everything before it, across partitions.
 *
 * **Field history is derived, not stored.** FR-14.2 asks for the history of a
 * record's fields, and every `update` entry already carries `before` and
 * `after`. A separate `field_history` table would be a second copy of the same
 * facts that could disagree with the first — and the audit log is the copy with
 * no UPDATE grant.
 */
export interface AuditEntryRow {
  id: string;
  actorId: string | null;
  action: string;
  objectType: string;
  objectId: string | null;
  before: Record<string, unknown> | null;
  after: Record<string, unknown> | null;
  ip: string | null;
  at: Date;
}

export interface FieldChange {
  field: string;
  from: unknown;
  to: unknown;
  actorId: string | null;
  at: Date;
}

@Injectable()
export class AuditService {
  constructor(
    private readonly db: TenantDb,
    private readonly access: AccessService,
  ) {}

  /**
   * The searchable log (FR-14.1).
   *
   * Filters are ANDed and every one is optional. `from`/`to` matter most: they
   * are what lets the planner prune partitions instead of scanning three years.
   */
  async search(
    principal: SecurityPrincipal,
    options: {
      actorId?: string | undefined;
      objectType?: string | undefined;
      objectId?: string | undefined;
      action?: string | undefined;
      from?: string | undefined;
      to?: string | undefined;
      cursor?: string | undefined;
      limit?: number | undefined;
    } = {},
  ): Promise<{ items: AuditEntryRow[]; nextCursor: string | null }> {
    // `audit.read` is held by Super Admin, Manager and Read-only (FRD 3.3).
    // There is no record ACL here on purpose: the audit log is an oversight
    // tool, and an oversight tool filtered by what the overseer owns would be
    // useless for the thing it exists to do.
    this.access.requirePermission(principal, 'audit.read');

    const pageSize = Math.min(Math.max(options.limit ?? 50, 1), 200);
    const [cursorAt, cursorId] = options.cursor
      ? decodeCursor(options.cursor)
      : [null, null];

    const result = await this.db.read('audit.search', async ({ client }) =>
      client.query<{
        id: string;
        actor_id: string | null;
        action: string;
        object_type: string;
        object_id: string | null;
        before: Record<string, unknown> | null;
        after: Record<string, unknown> | null;
        ip: string | null;
        at: Date;
      }>(
        `SELECT id, actor_id, action, object_type, object_id, before, after,
                ip::text, at
           FROM audit_event
          WHERE tenant_id = current_setting('app.tenant_id')::uuid
            AND ($1::uuid IS NULL OR actor_id = $1)
            AND ($2::text IS NULL OR object_type = $2)
            AND ($3::uuid IS NULL OR object_id = $3)
            AND ($4::text IS NULL OR action = $4)
            AND ($5::timestamptz IS NULL OR at >= $5)
            AND ($6::timestamptz IS NULL OR at <= $6)
            AND ($7::timestamptz IS NULL
                 OR at < $7
                 OR (at = $7 AND id < $8::uuid))
          ORDER BY at DESC, id DESC
          LIMIT $9`,
        [
          options.actorId ?? null,
          options.objectType ?? null,
          options.objectId ?? null,
          options.action ?? null,
          options.from ?? null,
          options.to ?? null,
          cursorAt,
          cursorId,
          pageSize + 1,
        ],
      ),
    );

    const page = result.rows.slice(0, pageSize);
    const hasMore = result.rows.length > pageSize;
    const last = page[page.length - 1];

    return {
      items: page.map((row) => ({
        id: row.id,
        actorId: row.actor_id,
        action: row.action,
        objectType: row.object_type,
        objectId: row.object_id,
        before: row.before,
        after: row.after,
        ip: row.ip,
        at: row.at,
      })),
      nextCursor: hasMore && last ? encodeCursor(last.at, last.id) : null,
    };
  }

  /**
   * Field-level history for one record (FR-14.2).
   *
   * Derived from the `before`/`after` pairs the audit writer already stores:
   * every key whose value differs becomes one change. Redaction has already
   * happened at write time — a password hash or a token never reached the row —
   * so nothing here has to remember to hide anything, which is the right place
   * for that decision to have been made.
   */
  async fieldHistory(
    principal: SecurityPrincipal,
    objectType: string,
    objectId: string,
    options: { field?: string | undefined; limit?: number | undefined } = {},
  ): Promise<FieldChange[]> {
    this.access.requirePermission(principal, 'audit.read');

    const result = await this.db.read('audit.fieldHistory', async ({ client }) =>
      client.query<{
        actor_id: string | null;
        before: Record<string, unknown> | null;
        after: Record<string, unknown> | null;
        at: Date;
      }>(
        `SELECT actor_id, before, after, at
           FROM audit_event
          WHERE tenant_id = current_setting('app.tenant_id')::uuid
            AND object_type = $1
            AND object_id = $2
            AND action IN ('update', 'create', 'merge', 'permission')
          ORDER BY at DESC, id DESC
          LIMIT $3`,
        [objectType, objectId, Math.min(options.limit ?? 200, 500)],
      ),
    );

    const changes: FieldChange[] = [];

    for (const row of result.rows) {
      const before = row.before ?? {};
      const after = row.after ?? {};

      for (const key of new Set([...Object.keys(before), ...Object.keys(after)])) {
        if (options.field && key !== options.field) continue;

        const from = before[key];
        const to = after[key];
        // `writeDiff` already stores only what changed, but `write` does not —
        // a create carries the whole `after`. Comparing here means both shapes
        // produce the same history.
        if (JSON.stringify(from) === JSON.stringify(to)) continue;

        changes.push({
          field: key,
          from: from ?? null,
          to: to ?? null,
          actorId: row.actor_id,
          at: row.at,
        });
      }
    }

    return changes;
  }
}
