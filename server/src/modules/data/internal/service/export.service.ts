import { Inject, Injectable } from '@nestjs/common';
import { AuditWriter } from '../../../../shared-kernel/audit/audit.writer.js';
import { TenantDb } from '../../../../shared-kernel/db/tenant-db.js';
import { ForbiddenError, NotFoundError } from '../../../../shared-kernel/errors/problem.js';
import { newId, type Uuid } from '../../../../shared-kernel/ids/uuidv7.js';
import type { SecurityPrincipal } from '../../../../shared-kernel/security/principal.js';
import {
  requireTenantContext,
  runInTenantContext,
} from '../../../../shared-kernel/tenant/tenant-context.js';
import { AccessService, UserService } from '../../../identity/index.js';
import { STORAGE_PROVIDER, type StorageProvider } from '../../../activity/index.js';
import { MAIL_SENDER, type MailSender } from '../../../notification/index.js';
import { ReportService, reportFiltersSchema, toCsv } from '../../../reporting/index.js';
import { EXPORT_OBJECTS } from '../../dto/data.dto.js';
import { DataQueue } from '../jobs/data.queue.js';

/**
 * Exports (FR-12.3, and FR-09.2's report CSV).
 *
 * Three FR-12.3 rules, each enforced in the worker where the rows are read,
 * not in the request:
 *
 *   **Permission.** Rows are read with the requester's record ACL — the same
 *   predicate their list view uses — so an export can never contain a record
 *   its requester could not open.
 *
 *   **Cap.** Without `export.bulk` (reps) an export stops at 200 rows and says
 *   so; with it (managers and up) there is no product cap, only a 100k safety
 *   limit. The cap is on the file, not on the request, so it cannot be dodged
 *   by asking for fewer columns.
 *
 *   **Watermark and audit.** Every row carries `exported_by` — who and when —
 *   so a leaked file names its source, and every export writes an audit entry.
 *
 * The file goes to object storage with a 24-hour signed link, emailed to the
 * requester. Nothing is streamed through the API tier.
 */
export const REP_EXPORT_CAP = 200;
export const HARD_EXPORT_LIMIT = 100_000;
export const EXPORT_LINK_SECONDS = 24 * 60 * 60;

export { EXPORT_OBJECTS };
export type ExportObject = (typeof EXPORT_OBJECTS)[number];

interface ObjectDefinition {
  readonly permission: string;
  readonly table: string;
  readonly alias: string;
  readonly owner: string;
  readonly team: string;
  readonly statusColumn?: string;
  /** Column key → SQL expression. The allow-list IS the column list. */
  readonly columns: Readonly<Record<string, string>>;
}

const OBJECTS: Record<Exclude<ExportObject, 'report'>, ObjectDefinition> = {
  lead: {
    permission: 'lead.read', table: 'lead', alias: 'l', owner: 'l.owner_id', team: 'l.owner_team_id',
    statusColumn: 'l.status::text',
    columns: {
      id: 'l.id', firstName: 'l.first_name', lastName: 'l.last_name', company: 'l.company',
      email: `(SELECT e.email::text FROM lead_email e WHERE e.lead_id = l.id ORDER BY e.is_primary DESC LIMIT 1)`,
      phone: `(SELECT p.e164 FROM lead_phone p WHERE p.lead_id = l.id ORDER BY p.is_primary DESC LIMIT 1)`,
      status: 'l.status::text', score: 'l.score', businessLine: 'l.business_line::text',
      campaign: 'l.campaign', ownerId: 'l.owner_id', createdAt: 'l.created_at',
    },
  },
  contact: {
    permission: 'contact.read', table: 'contact', alias: 'c', owner: 'c.owner_id', team: 'c.owner_team_id',
    columns: {
      id: 'c.id', firstName: 'c.first_name', lastName: 'c.last_name', title: 'c.title',
      email: `(SELECT e.email::text FROM contact_email e WHERE e.contact_id = c.id ORDER BY e.is_primary DESC LIMIT 1)`,
      accountId: 'c.account_id', ownerId: 'c.owner_id', createdAt: 'c.created_at',
    },
  },
  account: {
    permission: 'account.read', table: 'account', alias: 'a', owner: 'a.owner_id', team: 'a.owner_team_id',
    columns: {
      id: 'a.id', name: 'a.name', type: 'a.type', industry: 'a.industry', hqCountry: 'a.hq_country',
      employeeCount: 'a.employee_count', ownerId: 'a.owner_id', createdAt: 'a.created_at',
    },
  },
  opportunity: {
    permission: 'deal.read', table: 'opportunity', alias: 'o', owner: 'o.owner_id', team: 'o.owner_team_id',
    statusColumn: 'o.status::text',
    columns: {
      id: 'o.id', name: 'o.name', amount: 'o.amount', currency: 'o.currency', amountBase: 'o.amount_base',
      stage: '(SELECT s.name FROM stage s WHERE s.id = o.stage_id)', status: 'o.status::text',
      expectedClose: 'o.expected_close', ownerId: 'o.owner_id', createdAt: 'o.created_at',
    },
  },
};

export function exportColumnsFor(object: ExportObject): string[] | null {
  return object === 'report' ? null : Object.keys(OBJECTS[object].columns);
}

export interface ExportRequest {
  readonly object: ExportObject;
  readonly columns?: readonly string[] | undefined;
  readonly reportKey?: string | undefined;
  readonly filter?: Record<string, unknown> | undefined;
}

interface ExportRow {
  id: string;
  object_type: ExportObject;
  columns: string[];
  filter: Record<string, unknown>;
  status: string;
  row_count: number | null;
  capped: boolean;
  storage_key: string | null;
  expires_at: Date | null;
  error: string | null;
  requested_by: string;
  created_at: Date;
  finished_at: Date | null;
}

@Injectable()
export class ExportService {
  constructor(
    private readonly db: TenantDb,
    private readonly audit: AuditWriter,
    private readonly access: AccessService,
    private readonly users: UserService,
    private readonly reports: ReportService,
    @Inject(STORAGE_PROVIDER) private readonly storage: StorageProvider,
    @Inject(MAIL_SENDER) private readonly mail: MailSender,
    private readonly queue: DataQueue,
  ) {}

  async request(principal: SecurityPrincipal, input: ExportRequest) {
    let columns: string[];
    if (input.object === 'report') {
      this.access.requirePermission(principal, 'report.read');
      if (!input.reportKey || !this.reports.has(input.reportKey)) {
        throw new NotFoundError('Report', input.reportKey ?? '');
      }
      columns = [];
    } else {
      const definition = OBJECTS[input.object];
      this.access.requirePermission(principal, definition.permission);
      const allowed = Object.keys(definition.columns);
      columns = input.columns && input.columns.length > 0 ? [...input.columns] : allowed;
      const unknown = columns.filter((column) => !allowed.includes(column));
      if (unknown.length > 0) {
        throw new ForbiddenError(`Not exportable: ${unknown.join(', ')}.`);
      }
    }

    const jobId = await this.db.transaction('export.request', async (tx) => {
      const id = newId();
      await tx.client.query(
        `INSERT INTO export_job (id, tenant_id, object_type, columns, filter, requested_by)
         VALUES ($1, $2, $3, $4, $5, $6)`,
        [id, tx.context.tenantId, input.object, JSON.stringify(columns),
         JSON.stringify({ ...(input.filter ?? {}), ...(input.reportKey ? { reportKey: input.reportKey } : {}) }),
         principal.userId],
      );
      return id;
    });

    await this.queue.enqueueExport({ tenantId: requireTenantContext('export.request').tenantId, id: jobId });
    return { exportId: jobId, status: 'queued' };
  }

  /** The job's entry point, run as the requester so their ACL applies. */
  async process(tenantId: string, exportId: string): Promise<{ rowCount: number; capped: boolean }> {
    const job = await runInTenantContext(
      { tenantId: tenantId as Uuid, userId: null, correlationId: newId(), source: 'export.load' },
      () => this.load(exportId),
    );
    if (!job) throw new NotFoundError('Export', exportId);
    if (job.status === 'completed') return { rowCount: job.row_count ?? 0, capped: job.capped };

    return runInTenantContext(
      { tenantId: tenantId as Uuid, userId: job.requested_by as Uuid, correlationId: newId(), source: 'export.process' },
      async () => {
        try {
          return await this.processInScope(job);
        } catch (error) {
          await this.db.transaction('export.fail', async (tx) => {
            await tx.client.query(
              `UPDATE export_job SET status = 'failed', error = $2, finished_at = now() WHERE id = $1`,
              [exportId, error instanceof Error ? error.message.slice(0, 500) : 'Export failed'],
            );
          });
          throw error;
        }
      },
    );
  }

  private async processInScope(job: ExportRow): Promise<{ rowCount: number; capped: boolean }> {
    const principal = await this.access.loadPrincipal(job.requested_by as Uuid, newId());
    if (!principal) throw new ForbiddenError('The requester can no longer export.');
    const user = await this.users.byId(job.requested_by);

    const limit = this.hasBulkExport(principal) ? HARD_EXPORT_LIMIT : REP_EXPORT_CAP;
    const { columns, rows } = await this.rowsFor(principal, job, limit + 1);
    const capped = rows.length > limit;
    const kept = rows.slice(0, limit);

    // FR-12.3's watermark: on every row, so a fragment of the file still names it.
    const watermark = `${user.email} ${new Date().toISOString()}`;
    const withMark = kept.map((row) => ({ ...row, exported_by: watermark }));
    const csv = toCsv([...columns, 'exported_by'], withMark);

    const filename = `${job.object_type}${job.filter.reportKey ? `-${String(job.filter.reportKey)}` : ''}-export-${new Date().toISOString().slice(0, 10)}.csv`;
    const stored = await this.storage.put({
      tenantId: requireTenantContext('export.store').tenantId,
      filename,
      contentType: 'text/csv',
      body: new Uint8Array(Buffer.from(csv, 'utf8')),
    });
    const expiresAt = new Date(Date.now() + EXPORT_LINK_SECONDS * 1000);
    const url = await this.storage.presignDownload(stored.storageKey, filename, EXPORT_LINK_SECONDS);

    await this.db.transaction('export.complete', async (tx) => {
      await tx.client.query(
        `UPDATE export_job SET status = 'completed', row_count = $2, capped = $3, storage_key = $4,
                expires_at = $5, finished_at = now()
          WHERE id = $1`,
        [job.id, kept.length, capped, stored.storageKey, expiresAt],
      );
      await this.audit.write(tx, {
        action: 'export',
        objectType: job.object_type,
        objectId: job.id,
        after: { rowCount: kept.length, capped, columns, filter: job.filter },
      });
    });

    await this.mail.send({
      to: user.email,
      subject: `Your ${job.object_type} export is ready`,
      text:
        `${kept.length} rows${capped ? ` (capped at ${limit} — ask a manager for a full export)` : ''}.\n\n` +
        `Download (expires in 24 hours):\n${url}\n`,
    });

    return { rowCount: kept.length, capped };
  }

  async get(principal: SecurityPrincipal, exportId: string) {
    const job = await this.load(exportId);
    if (!job || job.requested_by !== principal.userId) throw new NotFoundError('Export', exportId);
    const live = job.storage_key && job.expires_at && job.expires_at.getTime() > Date.now();
    return {
      id: job.id,
      object: job.object_type,
      status: job.status,
      rowCount: job.row_count,
      capped: job.capped,
      expiresAt: job.expires_at,
      downloadUrl: live
        ? await this.storage.presignDownload(
            job.storage_key!,
            `${job.object_type}-export.csv`,
            Math.floor((job.expires_at!.getTime() - Date.now()) / 1000),
          )
        : null,
      error: job.error,
    };
  }

  private hasBulkExport(principal: SecurityPrincipal): boolean {
    try {
      this.access.requirePermission(principal, 'export.bulk');
      return true;
    } catch {
      return false;
    }
  }

  private async rowsFor(
    principal: SecurityPrincipal,
    job: ExportRow,
    limit: number,
  ): Promise<{ columns: string[]; rows: Array<Record<string, unknown>> }> {
    if (job.object_type === 'report') {
      const key = String(job.filter.reportKey ?? '');
      const { reportKey: _ignored, ...rest } = job.filter;
      const result = await this.reports.run(principal, key, reportFiltersSchema.parse(rest));
      return { columns: [...result.columns], rows: result.rows.slice(0, limit) };
    }

    const definition = OBJECTS[job.object_type];
    const scope = this.access.requirePermission(principal, definition.permission);
    const params: unknown[] = [];
    const bind = (value: unknown, cast = '') => {
      params.push(value);
      return `$${params.length}${cast}`;
    };

    const where: string[] = [
      `${definition.alias}.tenant_id = current_setting('app.tenant_id')::uuid`,
      `${definition.alias}.deleted_at IS NULL`,
    ];
    if (scope === 'own' || (scope === 'team' && !principal.teamId)) {
      where.push(`${definition.owner} = ${bind(principal.userId, '::uuid')}`);
    } else if (scope === 'team') {
      where.push(`(${definition.owner} = ${bind(principal.userId, '::uuid')} OR ${definition.team} = ${bind(principal.teamId, '::uuid')})`);
    }

    const filter = job.filter;
    if (typeof filter.ownerId === 'string') where.push(`${definition.owner} = ${bind(filter.ownerId, '::uuid')}`);
    if (typeof filter.status === 'string' && definition.statusColumn) {
      where.push(`${definition.statusColumn} = ${bind(filter.status)}`);
    }
    if (typeof filter.createdFrom === 'string') {
      where.push(`${definition.alias}.created_at >= ${bind(filter.createdFrom, '::date')}`);
    }
    if (typeof filter.createdTo === 'string') {
      where.push(`${definition.alias}.created_at < ${bind(filter.createdTo, '::date')} + 1`);
    }

    const select = job.columns.map((column) => `${definition.columns[column]} AS "${column}"`).join(', ');
    const sql = `SELECT ${select} FROM ${definition.table} ${definition.alias}
                  WHERE ${where.join(' AND ')}
                  ORDER BY ${definition.alias}.created_at DESC
                  LIMIT ${bind(limit)}`;

    const result = await this.db.read(`export.${job.object_type}`, async ({ client }) =>
      client.query<Record<string, unknown>>(sql, params),
    );
    return { columns: job.columns, rows: result.rows };
  }

  private async load(exportId: string): Promise<ExportRow | null> {
    const result = await this.db.read('export.load', async ({ client }) =>
      client.query<ExportRow>(`SELECT * FROM export_job WHERE id = $1`, [exportId]),
    );
    return result.rows[0] ?? null;
  }
}
