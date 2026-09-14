import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { inject } from 'vitest';
import ExcelJS from 'exceljs';
import { Redis } from 'ioredis';
import { AuditWriter } from '../src/shared-kernel/audit/audit.writer.js';
import { createPool } from '../src/shared-kernel/db/pools.js';
import { TenantDb } from '../src/shared-kernel/db/tenant-db.js';
import { newId, type Uuid } from '../src/shared-kernel/ids/uuidv7.js';
import type { SecurityPrincipal } from '../src/shared-kernel/security/principal.js';
import { AccessService } from '../src/modules/identity/internal/service/access.service.js';
import { UserService } from '../src/modules/identity/internal/service/user.service.js';
import {
  LocalBreachChecker,
  PasswordService,
} from '../src/modules/identity/internal/service/password.service.js';
import { SessionService } from '../src/modules/identity/internal/service/session.service.js';
import { LeadService } from '../src/modules/lead/internal/service/lead.service.js';
import { MergeService } from '../src/modules/lead/internal/service/merge.service.js';
import { AssignmentService } from '../src/modules/lead/internal/service/assignment.service.js';
import { DedupeService } from '../src/modules/lead/internal/service/dedupe.service.js';
import { ScoringService } from '../src/modules/lead/internal/service/scoring.service.js';
import { SlaService } from '../src/modules/lead/internal/service/sla.service.js';
import { NullMailSender } from '../src/modules/notification/internal/adapter/smtp-mail.adapter.js';
import { ReportService } from '../src/modules/reporting/internal/service/report.service.js';
import { DataQueue } from '../src/modules/data/internal/jobs/data.queue.js';
import { ImportService, IMPORT_CHUNK_SIZE } from '../src/modules/data/internal/service/import.service.js';
import { ExportService, REP_EXPORT_CAP } from '../src/modules/data/internal/service/export.service.js';
import { exportRequestSchema, importPlanSchema } from '../src/modules/data/dto/data.dto.js';
import { FakeStorage } from './support/activity-fixture.js';
import { asSuperuser, asUser, ROLE, seedTeam, seedUser } from './support/identity-fixture.js';
import { SEEDED_TENANT } from './support/account-fixture.js';

/**
 * FR-12.2 import and FR-12.3 export, against the real database.
 *
 * Imports are driven through `ImportService.process` — the function the BullMQ
 * worker calls, with the tenant id the job carries and no ambient scope.
 */
const INBOUND = '01900000-0010-7000-8000-000000000002';

describe('data: import and export', () => {
  let pool: ReturnType<typeof createPool>;
  let db: TenantDb;
  let redis: Redis;
  let access: AccessService;
  let leads: LeadService;
  let storage: FakeStorage;
  let mail: NullMailSender;
  let imports: ImportService;
  let exports: ExportService;
  let queue: DataQueue;

  let manager: Uuid;
  let rep: Uuid;
  let otherRep: Uuid;
  let managerP: SecurityPrincipal;
  let repP: SecurityPrincipal;

  const s = newId().slice(-8);
  const defaults = { sourceId: INBOUND, businessLine: 'services' as const };

  const csv = (rows: string[][]) =>
    Buffer.from(rows.map((row) => row.map((cell) => `"${cell.replace(/"/g, '""')}"`).join(',')).join('\n'), 'utf8');

  const plan = (extra: Record<string, unknown> = {}) =>
    importPlanSchema.parse({
      mapping: { firstName: 'First Name', lastName: 'Last Name', company: 'Company', email: 'Email' },
      defaults,
      ...extra,
    });

  const leadsByCompanyPrefix = async (prefix: string) =>
    asSuperuser(async (client) => {
      const result = await client.query<{ id: string; company: string; deleted_at: Date | null }>(
        `SELECT id, company, deleted_at FROM lead WHERE company LIKE $1 ORDER BY company`,
        [`${prefix}%`],
      );
      return result.rows;
    });

  beforeAll(async () => {
    pool = createPool({ connectionString: inject('databaseUrl'), role: 'app', runtime: 'worker' });
    db = new TenantDb(pool);
    redis = new Redis(inject('redisUrl'), { maxRetriesPerRequest: null });
    const audit = new AuditWriter();
    access = new AccessService(db);
    const users = new UserService(db, new PasswordService(new LocalBreachChecker()), new SessionService(db), audit);
    leads = new LeadService(db, new DedupeService(db), new AssignmentService(db, redis), new SlaService(db), new ScoringService(db), audit);
    storage = new FakeStorage();
    mail = new NullMailSender();
    queue = new DataQueue(redis);
    imports = new ImportService(db, audit, access, leads, new MergeService(db, audit), storage, queue);
    exports = new ExportService(db, audit, access, users, new ReportService(db, access), storage, mail, queue);

    const teamA = await seedTeam(`data-a-${s}`);
    const teamB = await seedTeam(`data-b-${s}`);
    manager = await seedUser({ email: `data.manager.${s}@medro.test`, roleId: ROLE.salesManager });
    rep = await seedUser({ email: `data.rep.${s}@medro.test`, roleId: ROLE.salesRep, teamId: teamA });
    otherRep = await seedUser({ email: `data.other.${s}@medro.test`, roleId: ROLE.salesRep, teamId: teamB });
    managerP = (await asUser(manager, () => access.loadPrincipal(manager, newId())))!;
    repP = (await asUser(rep, () => access.loadPrincipal(rep, newId())))!;
  }, 120_000);

  afterAll(async () => {
    await asSuperuser(async (client) => {
      await client.query(`DELETE FROM lead WHERE company LIKE $1`, [`%${s}%`]);
    });
    await queue.close();
    await redis.quit();
    await pool.end();
  }, 120_000);

  // --- FR-12.2 import ------------------------------------------------------

  it('FR-12.2: an upload returns headers, sample rows and a suggested mapping', async () => {
    const result = await asUser(manager, () =>
      imports.upload(managerP, {
        originalname: 'leads.csv',
        buffer: csv([
          ['First Name', 'Last Name', 'Company', 'Email', 'Phone Number'],
          ['Asha', 'Rao', `Upload ${s} One`, `asha.${s}@one.test`, '+91 98450 00001'],
        ]),
      }),
    );

    expect(result.headers).toEqual(['First Name', 'Last Name', 'Company', 'Email', 'Phone Number']);
    expect(result.totalRows).toBe(1);
    expect(result.sampleRows).toHaveLength(1);
    expect(result.suggestedMapping).toEqual({
      firstName: 'First Name',
      lastName: 'Last Name',
      company: 'Company',
      email: 'Email',
      phone: 'Phone Number',
    });
  });

  it('FR-12.2: XLSX files parse to the same shape as CSV', async () => {
    const workbook = new ExcelJS.Workbook();
    const sheet = workbook.addWorksheet('Leads');
    sheet.addRow(['First Name', 'Company', 'Email']);
    sheet.addRow(['Ravi', `Xlsx ${s} Co`, `ravi.${s}@xlsx.test`]);
    const buffer = Buffer.from(await workbook.xlsx.writeBuffer());

    const result = await asUser(manager, () =>
      imports.upload(managerP, { originalname: 'leads.xlsx', buffer }),
    );
    expect(result.headers).toEqual(['First Name', 'Company', 'Email']);
    expect(result.sampleRows[0]).toEqual(['Ravi', `Xlsx ${s} Co`, `ravi.${s}@xlsx.test`]);
  });

  it('FR-12.2: preview shows the first rows, error counts over the whole file, and duplicates', async () => {
    const existing = await asUser(manager, () =>
      leads.create({ company: `Preview ${s} Existing`, emails: [`dup.${s}@preview.test`], sourceId: INBOUND, businessLine: 'services' }),
    );
    expect('blocked' in existing).toBe(false);

    const rows = [['First Name', 'Last Name', 'Company', 'Email']];
    for (let i = 0; i < 60; i += 1) rows.push(['P', String(i), `Preview ${s} ${i}`, `p${i}.${s}@preview.test`]);
    rows.push(['', '', `Preview ${s} NoChannel`, '']); // row 62: no email
    rows.push(['Bad', 'Email', `Preview ${s} BadEmail`, 'not-an-email']); // row 63
    rows[1] = ['Dup', 'Row', `Preview ${s} Dup`, `dup.${s}@preview.test`];

    const upload = await asUser(manager, () => imports.upload(managerP, { originalname: 'p.csv', buffer: csv(rows) }));
    const preview = await asUser(manager, () => imports.preview(managerP, upload.batchId, plan()));

    expect(preview.totalRows).toBe(62);
    expect(preview.rows).toHaveLength(50);
    expect(preview.errorRows).toBe(2);
    expect(preview.errorsByField.email).toBe(2);
    expect(preview.previewDuplicateRows).toBe(1);
    expect(preview.rows[0]!.duplicateOf).toBe((existing as { leadId: string }).leadId);
  });

  it('FR-12.2: a mapping naming a column the file lacks is refused', async () => {
    const upload = await asUser(manager, () =>
      imports.upload(managerP, { originalname: 'x.csv', buffer: csv([['Company'], [`Map ${s}`]]) }),
    );
    await expect(
      asUser(manager, () => imports.preview(managerP, upload.batchId, plan())),
    ).rejects.toMatchObject({ fieldErrors: expect.arrayContaining([expect.objectContaining({ code: 'unknown_column' })]) });
  });

  it('FR-12.2: a run creates leads through the lead service, skips duplicates, and writes an error file', async () => {
    await asUser(manager, () =>
      leads.create({ company: `Run ${s} Existing`, emails: [`existing.${s}@run.test`], sourceId: INBOUND, businessLine: 'services' }),
    );
    const upload = await asUser(manager, () =>
      imports.upload(managerP, {
        originalname: 'run.csv',
        buffer: csv([
          ['First Name', 'Last Name', 'Company', 'Email'],
          ['A', 'One', `Run ${s} A`, `a.${s}@run.test`],
          ['B', 'Two', `Run ${s} B`, `b.${s}@run.test`],
          ['Dup', 'Three', `Run ${s} Dup`, `existing.${s}@run.test`],
          ['', '', `Run ${s} Broken`, ''],
        ]),
      }),
    );

    await asUser(manager, () => imports.run(managerP, upload.batchId, plan({ saveMappingAs: `Standard ${s}` })));
    const result = await imports.process(SEEDED_TENANT, upload.batchId);
    expect(result.processed).toBe(4);

    const batch = await asUser(manager, () => imports.get(managerP, upload.batchId));
    expect(batch.status).toBe('completed');
    expect(batch.counts).toEqual({ created: 2, updated: 0, merged: 0, skipped: 1, failed: 1 });
    expect(batch.errorFileUrl).toContain('storage.test');

    const created = await leadsByCompanyPrefix(`Run ${s} `);
    expect(created.map((row) => row.company)).toEqual([`Run ${s} A`, `Run ${s} B`, `Run ${s} Existing`]);

    const mappings = await asUser(manager, () => imports.mappings(managerP));
    expect(mappings.map((m) => m.name)).toContain(`Standard ${s}`);

    // The error file names the row a spreadsheet user would see: 5.
    const errorKey = await asSuperuser(async (client) =>
      (await client.query<{ error_storage_key: string }>(`SELECT error_storage_key FROM import_batch WHERE id = $1`, [upload.batchId])).rows[0]!.error_storage_key,
    );
    const errorCsv = Buffer.from(storage.stored.get(errorKey)!).toString('utf8');
    expect(errorCsv.split('\r\n')[1]).toMatch(/^5,/);
  });

  it(`FR-12.2: large files run in ${IMPORT_CHUNK_SIZE}-row chunks and a retried job creates nothing twice`, async () => {
    const rows = [['Company', 'Email']];
    for (let i = 0; i < 2_300; i += 1) rows.push([`Chunk ${s} ${String(i).padStart(4, '0')}`, `c${i}.${s}@chunk.test`]);
    const upload = await asUser(manager, () => imports.upload(managerP, { originalname: 'big.csv', buffer: csv(rows) }));
    const chunkPlan = importPlanSchema.parse({ mapping: { company: 'Company', email: 'Email' }, defaults });

    await asUser(manager, () => imports.run(managerP, upload.batchId, chunkPlan));
    await imports.process(SEEDED_TENANT, upload.batchId);

    // Simulate a worker that died after the first chunk was recorded: the job
    // is redelivered with the batch still "running" at 1,000 rows.
    await asSuperuser((client) =>
      client.query(`UPDATE import_batch SET status = 'running', processed_rows = 1000 WHERE id = $1`, [upload.batchId]),
    );
    await imports.process(SEEDED_TENANT, upload.batchId);

    const batch = await asUser(manager, () => imports.get(managerP, upload.batchId));
    expect(batch.processedRows).toBe(2_300);
    expect(batch.counts.created).toBe(2_300);
    expect((await leadsByCompanyPrefix(`Chunk ${s} `)).length).toBe(2_300);
  }, 300_000);

  it('FR-12.2: "update" overwrites supplied fields, "merge" folds the row in, and rollback undoes what it can', async () => {
    const target = await asUser(manager, () =>
      leads.create({ firstName: 'Old', company: `Strategy ${s} Old Name`, emails: [`upd.${s}@strategy.test`], sourceId: INBOUND, businessLine: 'services' }),
    );
    const mergeTarget = await asUser(manager, () =>
      leads.create({ firstName: 'Keep', company: `Strategy ${s} Merge Old`, emails: [`mrg.${s}@strategy.test`], sourceId: INBOUND, businessLine: 'services' }),
    );
    const targetId = (target as { leadId: string }).leadId;
    const mergeId = (mergeTarget as { leadId: string }).leadId;

    const updateUpload = await asUser(manager, () =>
      imports.upload(managerP, {
        originalname: 'upd.csv',
        buffer: csv([
          ['First Name', 'Last Name', 'Company', 'Email'],
          ['New', 'Person', `Strategy ${s} New Name`, `upd.${s}@strategy.test`],
          ['Fresh', 'Lead', `Strategy ${s} Fresh`, `fresh.${s}@strategy.test`],
        ]),
      }),
    );
    await asUser(manager, () => imports.run(managerP, updateUpload.batchId, plan({ dedupeStrategy: 'update' })));
    await imports.process(SEEDED_TENANT, updateUpload.batchId);

    const afterUpdate = await asSuperuser(async (client) =>
      (await client.query<{ company: string; first_name: string }>(`SELECT company, first_name FROM lead WHERE id = $1`, [targetId])).rows[0]!,
    );
    expect(afterUpdate).toEqual({ company: `Strategy ${s} New Name`, first_name: 'New' });

    const mergeUpload = await asUser(manager, () =>
      imports.upload(managerP, {
        originalname: 'mrg.csv',
        buffer: csv([
          ['First Name', 'Last Name', 'Company', 'Email'],
          ['Merged', 'In', `Strategy ${s} Merge New`, `mrg.${s}@strategy.test`],
        ]),
      }),
    );
    await asUser(manager, () => imports.run(managerP, mergeUpload.batchId, plan({ dedupeStrategy: 'merge' })));
    await imports.process(SEEDED_TENANT, mergeUpload.batchId);
    const mergeBatch = await asUser(manager, () => imports.get(managerP, mergeUpload.batchId));
    expect(mergeBatch.counts.merged).toBe(1);
    const afterMerge = await asSuperuser(async (client) =>
      (await client.query<{ company: string }>(`SELECT company FROM lead WHERE id = $1`, [mergeId])).rows[0]!,
    );
    expect(afterMerge.company).toBe(`Strategy ${s} Merge New`);

    // Rollback the update batch: the fresh lead goes, the updated one reverts.
    const rolledBack = await asUser(manager, () => imports.rollback(managerP, updateUpload.batchId));
    expect(rolledBack).toMatchObject({ removed: 1, restored: 1, notReversible: 0 });

    const restored = await asSuperuser(async (client) =>
      (await client.query<{ company: string; first_name: string }>(`SELECT company, first_name FROM lead WHERE id = $1`, [targetId])).rows[0]!,
    );
    expect(restored).toEqual({ company: `Strategy ${s} Old Name`, first_name: 'Old' });
    const fresh = await leadsByCompanyPrefix(`Strategy ${s} Fresh`);
    expect(fresh[0]!.deleted_at).not.toBeNull();

    // A merge is reported as not reversible rather than silently skipped.
    const mergeRollback = await asUser(manager, () => imports.rollback(managerP, mergeUpload.batchId));
    expect(mergeRollback.notReversible).toBe(1);
  }, 120_000);

  it('FR-12.2: a rep cannot run imports', async () => {
    await expect(
      asUser(rep, () => imports.upload(repP, { originalname: 'r.csv', buffer: csv([['Company'], ['X']]) })),
    ).rejects.toThrow(/permission/);
  });

  // --- FR-12.3 export ------------------------------------------------------

  const seedLeads = (owner: Uuid, team: Uuid | null, count: number, prefix: string) =>
    asSuperuser((client) =>
      client.query(
        `INSERT INTO lead (id, tenant_id, owner_id, owner_team_id, company, source_id, business_line, status, created_at, updated_at)
         SELECT gen_random_uuid(), $1, $2, $3, $4 || ' ' || i, $5, 'services', 'new', now(), now()
           FROM generate_series(1, $6) AS i`,
        [SEEDED_TENANT, owner, team, prefix, INBOUND, count],
      ),
    );

  it('FR-12.3: an export is watermarked, audited, stored, and emailed with a 24-hour link', async () => {
    await seedLeads(manager, null, 3, `Export ${s} Mgr`);
    const requested = await asUser(manager, () =>
      exports.request(managerP, exportRequestSchema.parse({ object: 'lead', columns: ['id', 'company', 'status'], filter: { ownerId: manager } })),
    );
    const result = await exports.process(SEEDED_TENANT, requested.exportId);
    expect(result).toEqual({ rowCount: 3, capped: false });

    const job = await asUser(manager, () => exports.get(managerP, requested.exportId));
    expect(job.status).toBe('completed');
    expect(job.downloadUrl).toContain('storage.test');

    const key = await asSuperuser(async (client) =>
      (await client.query<{ storage_key: string }>(`SELECT storage_key FROM export_job WHERE id = $1`, [requested.exportId])).rows[0]!.storage_key,
    );
    const lines = Buffer.from(storage.stored.get(key)!).toString('utf8').split('\r\n');
    expect(lines[0]).toBe('id,company,status,exported_by');
    expect(lines[1]).toContain(`data.manager.${s}@medro.test`);

    const sent = (mail as unknown as { sent: Array<{ to: string; text: string }> }).sent.at(-1)!;
    expect(sent.to).toBe(`data.manager.${s}@medro.test`);
    expect(sent.text).toContain('expires=86400');

    const audit = await asSuperuser((client) =>
      client.query(`SELECT 1 FROM audit_event WHERE action = 'export' AND object_id = $1`, [requested.exportId]),
    );
    expect(audit.rowCount).toBe(1);
  });

  it(`FR-12.3: a rep's export is capped at ${REP_EXPORT_CAP} rows and says so`, async () => {
    const repTeam = repP.teamId as Uuid;
    await seedLeads(rep, repTeam, REP_EXPORT_CAP + 5, `Export ${s} Rep`);
    const requested = await asUser(rep, () => exports.request(repP, { object: 'lead', filter: { ownerId: rep } }));
    const result = await exports.process(SEEDED_TENANT, requested.exportId);

    expect(result).toEqual({ rowCount: REP_EXPORT_CAP, capped: true });
    const sent = (mail as unknown as { sent: Array<{ text: string }> }).sent.at(-1)!;
    expect(sent.text).toMatch(/capped at 200/);
  });

  it("FR-12.3: an export never contains records the requester cannot see", async () => {
    await seedLeads(otherRep, null, 4, `Export ${s} Other`);
    const requested = await asUser(rep, () => exports.request(repP, { object: 'lead', filter: { ownerId: otherRep } }));
    const result = await exports.process(SEEDED_TENANT, requested.exportId);
    expect(result.rowCount).toBe(0);
  });

  it('FR-12.3: a column outside the allow-list is refused, and another user cannot fetch the file', async () => {
    await expect(
      asUser(manager, () => exports.request(managerP, { object: 'lead', columns: ['id', 'password_hash'] })),
    ).rejects.toThrow(/Not exportable/);

    const requested = await asUser(manager, () => exports.request(managerP, { object: 'account', columns: ['id', 'name'] }));
    await expect(asUser(rep, () => exports.get(repP, requested.exportId))).rejects.toThrow(/Export/);
  });

  it('FR-09.2: a standard report exports as CSV through the same path', async () => {
    const requested = await asUser(manager, () =>
      exports.request(managerP, exportRequestSchema.parse({ object: 'report', reportKey: 'lead-funnel', filter: { ownerId: manager } })),
    );
    const result = await exports.process(SEEDED_TENANT, requested.exportId);
    expect(result.capped).toBe(false);

    const key = await asSuperuser(async (client) =>
      (await client.query<{ storage_key: string }>(`SELECT storage_key FROM export_job WHERE id = $1`, [requested.exportId])).rows[0]!.storage_key,
    );
    expect(Buffer.from(storage.stored.get(key)!).toString('utf8').split('\r\n')[0]).toBe(
      'source,subSource,businessLine,created,contacted,qualified,converted,conversionPct,exported_by',
    );
  });
});
