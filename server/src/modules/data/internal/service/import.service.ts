import { Inject, Injectable } from '@nestjs/common';
import { AuditWriter } from '../../../../shared-kernel/audit/audit.writer.js';
import { TenantDb } from '../../../../shared-kernel/db/tenant-db.js';
import {
  ConflictError,
  ForbiddenError,
  NotFoundError,
  ValidationError,
} from '../../../../shared-kernel/errors/problem.js';
import { newId, type Uuid } from '../../../../shared-kernel/ids/uuidv7.js';
import type { SecurityPrincipal } from '../../../../shared-kernel/security/principal.js';
import {
  requireTenantContext,
  runInTenantContext,
} from '../../../../shared-kernel/tenant/tenant-context.js';
import { AccessService } from '../../../identity/index.js';
import { LeadService, MergeService } from '../../../lead/index.js';
import { STORAGE_PROVIDER, type StorageProvider } from '../../../activity/index.js';
import { toCsv } from '../../../reporting/index.js';
import {
  mapLeadRow,
  suggestMapping,
  suppliedUpdatableFields,
  unknownColumns,
  UPDATABLE_FROM_IMPORT,
  type ImportDefaults,
  type ImportLookups,
  type ImportMapping,
  type RowError,
} from '../domain/lead-import.js';
import { parseTable, TabularError, type ParsedTable } from '../domain/tabular.js';
import { DataQueue } from '../jobs/data.queue.js';

/**
 * CSV/XLSX import (FR-12.2), and with it FR-02.2's CSV capture channel.
 *
 *   upload ──► preview (mapping, first 50 rows, error counts) ──► run ──► rollback
 *
 * **Every row goes through `LeadService.create`.** Normalisation, FR-02.1's
 * mandatory fields, dedupe, assignment, the SLA timer, scoring and the
 * LeadCreated event all happen exactly as for a lead typed into the form. An
 * import that wrote `lead` rows directly would be a second, weaker way in.
 *
 * **Chunks of 1,000 rows, each recorded in `import_row`.** A worker that dies
 * mid-file resumes at the first row with no ledger entry, so a retried job never
 * creates the same lead twice.
 *
 * **Rollback is honest about what it cannot undo.** Created leads are
 * soft-deleted; updated leads get their previous values back; merges are not
 * reversed — FR-02.5's merge re-parents history, and unpicking that is not a
 * rollback, it is a second merge in the other direction — so they are counted
 * and reported instead.
 */
export const IMPORT_CHUNK_SIZE = 1_000;
const PREVIEW_ROWS = 50;

type Strategy = 'skip' | 'update' | 'merge';

interface BatchRow {
  id: string;
  object_type: string;
  filename: string;
  format: string;
  file_storage_key: string;
  status: string;
  headers: string[];
  total_rows: number;
  processed_rows: number;
  mapping: ImportMapping | null;
  defaults: ImportDefaults | null;
  dedupe_strategy: Strategy | null;
  created_count: number;
  updated_count: number;
  merged_count: number;
  skipped_count: number;
  failed_count: number;
  error_storage_key: string | null;
  error: string | null;
  requested_by: string;
  created_at: Date;
  finished_at: Date | null;
  rolled_back_at: Date | null;
}

export interface ImportPlan {
  readonly mapping: ImportMapping;
  readonly defaults: ImportDefaults;
  readonly dedupeStrategy: Strategy;
  readonly saveMappingAs?: string | undefined;
}

@Injectable()
export class ImportService {
  constructor(
    private readonly db: TenantDb,
    private readonly audit: AuditWriter,
    private readonly access: AccessService,
    private readonly leads: LeadService,
    private readonly merges: MergeService,
    @Inject(STORAGE_PROVIDER) private readonly storage: StorageProvider,
    private readonly queue: DataQueue,
  ) {}

  async upload(
    principal: SecurityPrincipal,
    file: { originalname: string; buffer: Buffer | Uint8Array },
  ) {
    this.access.requirePermission(principal, 'import.run');

    const body = new Uint8Array(file.buffer);
    const table = await this.parse(file.originalname, body);
    const tenantId = requireTenantContext('import.upload').tenantId;
    const stored = await this.storage.put({
      tenantId,
      filename: file.originalname,
      contentType: table.format === 'csv' ? 'text/csv' : 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      body,
    });

    const batchId = await this.db.transaction('import.upload', async (tx) => {
      const id = newId();
      await tx.client.query(
        `INSERT INTO import_batch
           (id, tenant_id, object_type, filename, format, file_storage_key, headers, total_rows, requested_by)
         VALUES ($1, $2, 'lead', $3, $4, $5, $6, $7, $8)`,
        [id, tx.context.tenantId, file.originalname, table.format, stored.storageKey,
         JSON.stringify(table.headers), table.rows.length, principal.userId],
      );
      return id;
    });

    return {
      batchId,
      filename: file.originalname,
      headers: table.headers,
      totalRows: table.rows.length,
      sampleRows: table.rows.slice(0, PREVIEW_ROWS),
      suggestedMapping: suggestMapping(table.headers),
      savedMappings: await this.mappings(principal),
    };
  }

  /**
   * The first 50 rows mapped and checked for duplicates, plus error counts over
   * the WHOLE file — a problem on row 4,000 should be found before the run, not
   * after it.
   */
  async preview(principal: SecurityPrincipal, batchId: string, plan: ImportPlan) {
    const batch = await this.requireBatch(principal, batchId);
    const table = await this.loadTable(batch);
    this.assertMapping(plan.mapping, table.headers);
    const lookups = await this.lookups();

    let errorRows = 0;
    const errorsByField: Record<string, number> = {};
    const rows: Array<{ rowNumber: number; input: unknown; errors: RowError[]; duplicateOf: string | null }> = [];
    let duplicateRows = 0;

    for (const [index, row] of table.rows.entries()) {
      const mapped = mapLeadRow(table.headers, row, plan.mapping, plan.defaults, lookups);
      if (mapped.errors.length > 0) {
        errorRows += 1;
        for (const error of mapped.errors) errorsByField[error.field] = (errorsByField[error.field] ?? 0) + 1;
      }
      if (index < PREVIEW_ROWS) {
        const duplicates = mapped.input ? await this.leads.findBlockingDuplicates(mapped.input) : [];
        if (duplicates.length > 0) duplicateRows += 1;
        rows.push({
          rowNumber: index + 2,
          input: mapped.input,
          errors: mapped.errors,
          duplicateOf: duplicates[0]?.leadId ?? null,
        });
      }
    }

    if (plan.saveMappingAs) await this.saveMapping(plan.saveMappingAs, plan.mapping);

    return {
      batchId,
      totalRows: table.rows.length,
      validRows: table.rows.length - errorRows,
      errorRows,
      errorsByField,
      previewDuplicateRows: duplicateRows,
      rows,
    };
  }

  async run(principal: SecurityPrincipal, batchId: string, plan: ImportPlan) {
    const batch = await this.requireBatch(principal, batchId);
    if (batch.status !== 'uploaded') {
      throw new ConflictError(`This import is ${batch.status}; it can only be started once.`);
    }
    this.assertMapping(plan.mapping, batch.headers);
    if (plan.saveMappingAs) await this.saveMapping(plan.saveMappingAs, plan.mapping);

    await this.db.transaction('import.queue', async (tx) => {
      await tx.client.query(
        `UPDATE import_batch SET status = 'queued', mapping = $2, defaults = $3, dedupe_strategy = $4
          WHERE id = $1 AND status = 'uploaded'`,
        [batchId, JSON.stringify(plan.mapping), JSON.stringify(plan.defaults), plan.dedupeStrategy],
      );
    });

    // After commit, never inside it: the worker must find the row it is given.
    await this.queue.enqueueImport({ tenantId: requireTenantContext('import.run').tenantId, id: batchId });
    return { batchId, status: 'queued' };
  }

  /**
   * The job's entry point. Runs as the user who started the import, so every
   * created lead's `created_by` and audit entry name a person.
   */
  async process(tenantId: string, batchId: string): Promise<{ processed: number }> {
    const batch = await this.systemRead(tenantId, batchId);
    if (!batch) throw new NotFoundError('Import', batchId);
    if (batch.status === 'completed' || batch.status === 'rolled_back') {
      return { processed: batch.processed_rows };
    }

    return runInTenantContext(
      { tenantId: tenantId as Uuid, userId: batch.requested_by as Uuid, correlationId: newId(), source: 'import.process' },
      async () => {
        try {
          return await this.processInScope(batch);
        } catch (error) {
          await this.db.transaction('import.fail', async (tx) => {
            await tx.client.query(
              `UPDATE import_batch SET status = 'failed', error = $2, finished_at = now() WHERE id = $1`,
              [batch.id, error instanceof Error ? error.message.slice(0, 500) : 'Import failed'],
            );
          });
          throw error;
        }
      },
    );
  }

  private async processInScope(batch: BatchRow): Promise<{ processed: number }> {
    const table = await this.loadTable(batch);
    const lookups = await this.lookups();
    const mapping = batch.mapping ?? {};
    const defaults = batch.defaults!;
    const strategy = batch.dedupe_strategy ?? 'skip';

    await this.db.transaction('import.start', async (tx) => {
      await tx.client.query(
        `UPDATE import_batch SET status = 'running', started_at = coalesce(started_at, now()) WHERE id = $1`,
        [batch.id],
      );
    });

    for (let start = batch.processed_rows; start < table.rows.length; start += IMPORT_CHUNK_SIZE) {
      const end = Math.min(start + IMPORT_CHUNK_SIZE, table.rows.length);
      const done = await this.db.read('import.ledger', async ({ client }) =>
        client.query<{ row_number: number }>(
          `SELECT row_number FROM import_row WHERE batch_id = $1 AND row_number BETWEEN $2 AND $3`,
          [batch.id, start + 2, end + 1],
        ),
      );
      const already = new Set(done.rows.map((row) => row.row_number));

      for (let index = start; index < end; index += 1) {
        const rowNumber = index + 2; // 1-based, after the header row — what a spreadsheet shows.
        if (already.has(rowNumber)) continue;
        const outcome = await this.importRow(table.headers, table.rows[index]!, mapping, defaults, lookups, strategy);
        await this.db.transaction('import.row', async (tx) => {
          await tx.client.query(
            `INSERT INTO import_row (tenant_id, batch_id, row_number, outcome, record_id, errors, before)
             VALUES ($1, $2, $3, $4, $5, $6, $7) ON CONFLICT DO NOTHING`,
            [tx.context.tenantId, batch.id, rowNumber, outcome.outcome, outcome.recordId,
             outcome.errors ? JSON.stringify(outcome.errors) : null,
             outcome.before ? JSON.stringify(outcome.before) : null],
          );
        });
      }

      await this.recount(batch.id, end);
    }

    const errorKey = await this.writeErrorFile(batch, table);
    const final = await this.db.transaction('import.complete', async (tx) => {
      const updated = await tx.client.query<BatchRow>(
        `UPDATE import_batch SET status = 'completed', finished_at = now(), error_storage_key = $2
          WHERE id = $1 RETURNING *`,
        [batch.id, errorKey],
      );
      const row = updated.rows[0]!;
      await this.audit.write(tx, {
        action: 'import',
        objectType: 'import_batch',
        objectId: batch.id,
        after: {
          filename: row.filename,
          totalRows: row.total_rows,
          created: row.created_count,
          updated: row.updated_count,
          merged: row.merged_count,
          skipped: row.skipped_count,
          failed: row.failed_count,
          strategy,
        },
      });
      return row;
    });

    return { processed: final.processed_rows };
  }

  private async importRow(
    headers: string[],
    row: string[],
    mapping: ImportMapping,
    defaults: ImportDefaults,
    lookups: ImportLookups,
    strategy: Strategy,
  ): Promise<{ outcome: string; recordId: string | null; errors?: RowError[]; before?: Record<string, unknown> }> {
    const mapped = mapLeadRow(headers, row, mapping, defaults, lookups);
    if (!mapped.input) return { outcome: 'failed', recordId: null, errors: mapped.errors };

    try {
      const created = await this.leads.create(mapped.input);
      if (!('blocked' in created)) return { outcome: 'created', recordId: created.leadId };

      const existing = created.duplicates.find((candidate) => candidate.reason === 'email' || candidate.reason === 'phone')
        ?? created.duplicates[0]!;

      if (strategy === 'skip') return { outcome: 'skipped', recordId: existing.leadId };

      if (strategy === 'update') {
        const result = await this.leads.updateFields(existing.leadId, suppliedUpdatableFields(mapped.input));
        return { outcome: 'updated', recordId: existing.leadId, before: result.before };
      }

      // merge: the imported row becomes a lead, then merges into the existing
      // one with every field the row supplied taking precedence.
      const fresh = await this.leads.create(mapped.input, { createAnyway: true, canOverrideDuplicates: true });
      if ('blocked' in fresh) return { outcome: 'skipped', recordId: existing.leadId };
      const supplied = suppliedUpdatableFields(mapped.input);
      await this.merges.merge({
        survivorId: existing.leadId,
        losingId: fresh.leadId,
        fieldChoices: Object.fromEntries(
          Object.keys(supplied).map((key) => [UPDATABLE_FROM_IMPORT[key as keyof typeof UPDATABLE_FROM_IMPORT], 'losing' as const]),
        ),
      });
      return { outcome: 'merged', recordId: existing.leadId, before: { mergedLeadId: fresh.leadId } };
    } catch (error) {
      if (error instanceof ValidationError) {
        return {
          outcome: 'failed',
          recordId: null,
          errors: error.fieldErrors.map((e) => ({ field: e.field, detail: e.detail ?? e.code })),
        };
      }
      if (error instanceof ForbiddenError || error instanceof ConflictError) {
        return { outcome: 'failed', recordId: null, errors: [{ field: 'row', detail: error.message }] };
      }
      throw error;
    }
  }

  async rollback(principal: SecurityPrincipal, batchId: string) {
    const batch = await this.requireBatch(principal, batchId);
    if (batch.status !== 'completed') {
      throw new ConflictError(`Only a completed import can be rolled back; this one is ${batch.status}.`);
    }

    const rows = await this.db.read('import.rollbackRows', async ({ client }) =>
      client.query<{ row_number: number; outcome: string; record_id: string; before: Record<string, string | null> | null }>(
        `SELECT row_number, outcome, record_id, before FROM import_row
          WHERE batch_id = $1 AND outcome IN ('created', 'updated', 'merged')
          ORDER BY row_number DESC`,
        [batchId],
      ),
    );

    let removed = 0;
    let restored = 0;
    let notReversible = 0;

    for (const row of rows.rows) {
      if (row.outcome === 'merged') {
        notReversible += 1;
        continue;
      }
      try {
        if (row.outcome === 'created') {
          await this.leads.softDelete(row.record_id);
          removed += 1;
        } else {
          await this.leads.updateFields(row.record_id, row.before ?? {});
          restored += 1;
        }
      } catch (error) {
        // A lead someone deleted since the import is already rolled back.
        if (!(error instanceof NotFoundError)) throw error;
      }
      await this.db.transaction('import.rollbackRow', async (tx) => {
        await tx.client.query(
          `UPDATE import_row SET outcome = 'rolled_back' WHERE batch_id = $1 AND row_number = $2`,
          [batchId, row.row_number],
        );
      });
    }

    await this.db.transaction('import.rolledBack', async (tx) => {
      await tx.client.query(
        `UPDATE import_batch SET status = 'rolled_back', rolled_back_at = now(), rolled_back_by = $2 WHERE id = $1`,
        [batchId, principal.userId],
      );
      await this.audit.write(tx, {
        action: 'rollback',
        objectType: 'import_batch',
        objectId: batchId,
        after: { removed, restored, notReversible },
      });
    });

    return { batchId, status: 'rolled_back', removed, restored, notReversible };
  }

  async get(principal: SecurityPrincipal, batchId: string) {
    const batch = await this.requireBatch(principal, batchId);
    return {
      id: batch.id,
      filename: batch.filename,
      status: batch.status,
      totalRows: batch.total_rows,
      processedRows: batch.processed_rows,
      dedupeStrategy: batch.dedupe_strategy,
      counts: {
        created: batch.created_count,
        updated: batch.updated_count,
        merged: batch.merged_count,
        skipped: batch.skipped_count,
        failed: batch.failed_count,
      },
      errorFileUrl: batch.error_storage_key
        ? await this.storage.presignDownload(batch.error_storage_key, `${batch.filename}-errors.csv`, 86_400)
        : null,
      error: batch.error,
      createdAt: batch.created_at,
      finishedAt: batch.finished_at,
      rolledBackAt: batch.rolled_back_at,
    };
  }

  async mappings(principal: SecurityPrincipal) {
    this.access.requirePermission(principal, 'import.run');
    const result = await this.db.read('import.mappings', async ({ client }) =>
      client.query<{ id: string; name: string; mapping: ImportMapping }>(
        `SELECT id, name, mapping FROM import_mapping WHERE object_type = 'lead' ORDER BY name`,
      ),
    );
    return result.rows;
  }

  // --- internals -----------------------------------------------------------

  private async parse(filename: string, body: Uint8Array): Promise<ParsedTable> {
    try {
      return await parseTable(filename, body);
    } catch (error) {
      if (error instanceof TabularError) {
        throw new ValidationError([{ field: 'file', code: 'unreadable', detail: error.message }]);
      }
      throw error;
    }
  }

  private async loadTable(batch: BatchRow): Promise<ParsedTable> {
    return this.parse(batch.filename, await this.storage.get(batch.file_storage_key));
  }

  private assertMapping(mapping: ImportMapping, headers: readonly string[]): void {
    const missing = unknownColumns(mapping, headers);
    if (missing.length > 0) {
      throw new ValidationError(
        missing.map((header) => ({ field: 'mapping', code: 'unknown_column', detail: `The file has no column "${header}".` })),
      );
    }
  }

  private async saveMapping(name: string, mapping: ImportMapping): Promise<void> {
    await this.db.transaction('import.saveMapping', async (tx) => {
      await tx.client.query(
        `INSERT INTO import_mapping (id, tenant_id, object_type, name, mapping, created_by)
         VALUES ($1, $2, 'lead', $3, $4, $5)
         ON CONFLICT (tenant_id, object_type, name)
         DO UPDATE SET mapping = excluded.mapping, updated_at = now()`,
        [newId(), tx.context.tenantId, name, JSON.stringify(mapping), tx.context.userId],
      );
    });
  }

  /** Sub-source keys and territory codes — read-only reference data. */
  private async lookups(): Promise<ImportLookups> {
    return this.db.read('import.lookups', async ({ client }) => {
      const sources = await client.query<{ key: string; id: string; parent_id: string | null }>(
        `SELECT key, id, parent_id FROM lead_source WHERE active = true`,
      );
      const territories = await client.query<{ code: string; id: string }>(
        `SELECT code, id FROM territory WHERE deleted_at IS NULL`,
      );
      return {
        subSources: new Map(
          sources.rows
            .filter((row) => row.parent_id !== null)
            .map((row) => [row.key.toLowerCase(), { id: row.id, parentId: row.parent_id! }]),
        ),
        territories: new Map(territories.rows.map((row) => [row.code.toUpperCase(), row.id])),
      };
    });
  }

  private async recount(batchId: string, processedRows: number): Promise<void> {
    await this.db.transaction('import.recount', async (tx) => {
      await tx.client.query(
        `UPDATE import_batch b SET
            processed_rows = $2,
            created_count = c.created, updated_count = c.updated, merged_count = c.merged,
            skipped_count = c.skipped, failed_count = c.failed
           FROM (SELECT count(*) FILTER (WHERE outcome = 'created')::int AS created,
                        count(*) FILTER (WHERE outcome = 'updated')::int AS updated,
                        count(*) FILTER (WHERE outcome = 'merged')::int AS merged,
                        count(*) FILTER (WHERE outcome = 'skipped')::int AS skipped,
                        count(*) FILTER (WHERE outcome = 'failed')::int AS failed
                   FROM import_row WHERE batch_id = $1) c
          WHERE b.id = $1`,
        [batchId, processedRows],
      );
    });
  }

  /** The rows that failed, with their errors first and the original cells after. */
  private async writeErrorFile(batch: BatchRow, table: ParsedTable): Promise<string | null> {
    const failed = await this.db.read('import.failedRows', async ({ client }) =>
      client.query<{ row_number: number; errors: RowError[] }>(
        `SELECT row_number, errors FROM import_row WHERE batch_id = $1 AND outcome = 'failed' ORDER BY row_number`,
        [batch.id],
      ),
    );
    if (failed.rows.length === 0) return null;

    const columns = ['row', 'errors', ...table.headers];
    const rows = failed.rows.map((row) => {
      const cells = table.rows[row.row_number - 2] ?? [];
      return {
        row: row.row_number,
        errors: (row.errors ?? []).map((e) => `${e.field}: ${e.detail}`).join('; '),
        ...Object.fromEntries(table.headers.map((header, index) => [header, cells[index] ?? ''])),
      };
    });

    const stored = await this.storage.put({
      tenantId: requireTenantContext('import.errorFile').tenantId,
      filename: `${batch.filename}-errors.csv`,
      contentType: 'text/csv',
      body: new Uint8Array(Buffer.from(toCsv(columns, rows), 'utf8')),
    });
    return stored.storageKey;
  }

  private async requireBatch(principal: SecurityPrincipal, batchId: string): Promise<BatchRow> {
    const scope = this.access.requirePermission(principal, 'import.run');
    const result = await this.db.read('import.batch', async ({ client }) =>
      client.query<BatchRow>(`SELECT * FROM import_batch WHERE id = $1`, [batchId]),
    );
    const batch = result.rows[0];
    // Someone else's import is not found, not forbidden, below `all` scope.
    if (!batch || (scope !== 'all' && batch.requested_by !== principal.userId)) {
      throw new NotFoundError('Import', batchId);
    }
    return batch;
  }

  private async systemRead(tenantId: string, batchId: string): Promise<BatchRow | null> {
    return runInTenantContext(
      { tenantId: tenantId as Uuid, userId: null, correlationId: newId(), source: 'import.load' },
      async () => {
        const result = await this.db.read('import.batchSystem', async ({ client }) =>
          client.query<BatchRow>(`SELECT * FROM import_batch WHERE id = $1`, [batchId]),
        );
        return result.rows[0] ?? null;
      },
    );
  }
}
