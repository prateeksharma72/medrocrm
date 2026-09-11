import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { AuditWriter } from '../src/shared-kernel/audit/audit.writer.js';
import { createPool } from '../src/shared-kernel/db/pools.js';
import { TenantDb } from '../src/shared-kernel/db/tenant-db.js';
import {
  ConflictError,
  ValidationError,
} from '../src/shared-kernel/errors/problem.js';
import type { Uuid } from '../src/shared-kernel/ids/uuidv7.js';
import { CustomFieldService } from '../src/modules/admin/internal/service/custom-field.service.js';
import { ConfigurationService } from '../src/modules/admin/internal/service/configuration.service.js';
import { PipelineConfigService } from '../src/modules/pipeline/internal/service/pipeline-config.service.js';
import {
  asSuperuser,
  asUser,
  ROLE,
  seedUser,
} from './support/identity-fixture.js';
import type { Pool } from 'pg';

/**
 * FR-12.4 (custom fields), FR-16.1 (admin console) and FR-04.1 (pipelines).
 *
 * The through-line is "configuration over code": everything asserted here must
 * be changeable by an admin without a deployment, and every change must leave
 * an audit entry.
 */
describe.runIf(inject('containersAvailable'))('admin: configuration', () => {
  let pool: Pool;
  let db: TenantDb;
  let customFields: CustomFieldService;
  let configuration: ConfigurationService;
  let pipelines: PipelineConfigService;
  let admin: Uuid;

  beforeAll(async () => {
    pool = createPool({
      connectionString: inject('databaseUrl'),
      role: 'app',
      runtime: 'web',
    });
    db = new TenantDb(pool);
    const audit = new AuditWriter();
    customFields = new CustomFieldService(db, audit);
    configuration = new ConfigurationService(db, audit);
    pipelines = new PipelineConfigService(db, audit);

    admin = await seedUser({
      email: 'config.admin@medro.test',
      roleId: ROLE.superAdmin,
    });
  });

  afterAll(async () => {
    await pool.end();
  });

  // --- FR-12.4 custom fields ---------------------------------------------

  it('FR-12.4: a new field is available to validation immediately, with no deployment', async () => {
    await asUser(admin, () =>
      customFields.create({
        objectType: 'lead',
        key: 'employee_count',
        label: 'Employee count',
        fieldType: 'number',
        config: { min: 1, max: 1_000_000 },
      }),
    );

    const accepted = await asUser(admin, () =>
      customFields.validate('lead', { employee_count: 250 }),
    );
    expect(accepted).toEqual({ employee_count: 250 });
  });

  it('FR-12.4: the definition drives validation, so a wrong type is rejected', async () => {
    await expect(
      asUser(admin, () => customFields.validate('lead', { employee_count: 'many' })),
    ).rejects.toThrow(ValidationError);
  });

  it('FR-12.4: an undefined custom field is rejected rather than stored', async () => {
    await expect(
      asUser(admin, () => customFields.validate('lead', { not_a_field: 1 })),
    ).rejects.toThrow(ValidationError);
  });

  it('FR-12.4: a duplicate key on the same object is refused', async () => {
    await expect(
      asUser(admin, () =>
        customFields.create({
          objectType: 'lead',
          key: 'employee_count',
          label: 'Duplicate',
          fieldType: 'number',
        }),
      ),
    ).rejects.toThrow(ConflictError);
  });

  it('FR-12.4: the same key on a different object is fine', async () => {
    // Definitions are scoped per object; `cf.region` on a lead and on an
    // account are different fields.
    await expect(
      asUser(admin, () =>
        customFields.create({
          objectType: 'account',
          key: 'employee_count',
          label: 'Employee count',
          fieldType: 'number',
        }),
      ),
    ).resolves.toBeTruthy();
  });

  it('FR-12.4: a key that would break the cf.<key> filter grammar is refused', async () => {
    await expect(
      asUser(admin, () =>
        customFields.create({
          objectType: 'lead',
          key: 'Bad Key.With:Punctuation',
          label: 'Bad',
          fieldType: 'text',
        }),
      ),
    ).rejects.toThrow(ValidationError);
  });

  it('FR-12.4: a picklist field must name a picklist that exists', async () => {
    await expect(
      asUser(admin, () =>
        customFields.create({
          objectType: 'lead',
          key: 'sector',
          label: 'Sector',
          fieldType: 'picklist',
          config: { picklistKey: 'no_such_picklist' },
        }),
      ),
    ).rejects.toThrow(ValidationError);
  });

  it('FR-12.4: a picklist field resolves its values from the picklist at read time', async () => {
    await asUser(admin, () =>
      customFields.create({
        objectType: 'lead',
        key: 'industry_pick',
        label: 'Industry',
        fieldType: 'picklist',
        config: { picklistKey: 'industry' },
      }),
    );

    // A seeded value passes.
    await expect(
      asUser(admin, () => customFields.validate('lead', { industry_pick: 'bfsi' })),
    ).resolves.toEqual({ industry_pick: 'bfsi' });

    // One that is not in the picklist does not.
    await expect(
      asUser(admin, () => customFields.validate('lead', { industry_pick: 'mining' })),
    ).rejects.toThrow(ValidationError);
  });

  it('FR-16.1: adding a picklist value takes effect without a deployment', async () => {
    await asUser(admin, () =>
      configuration.addPicklistValue('industry', {
        value: 'mining',
        label: 'Mining',
      }),
    );

    // The same write that failed a moment ago now succeeds — no restart.
    await expect(
      asUser(admin, () => customFields.validate('lead', { industry_pick: 'mining' })),
    ).resolves.toEqual({ industry_pick: 'mining' });
  });

  it('FR-16.1: a retired picklist value stops being accepted but is not deleted', async () => {
    const id = await asUser(admin, () =>
      configuration.addPicklistValue('industry', {
        value: 'temporary',
        label: 'Temporary',
      }),
    );

    await asUser(admin, () => configuration.retirePicklistValue(id as Uuid));

    await expect(
      asUser(admin, () => customFields.validate('lead', { industry_pick: 'temporary' })),
    ).rejects.toThrow(ValidationError);

    // Still on disk: a closed deal that used it must not lose its category.
    const rows = await asSuperuser((client) =>
      client.query(`SELECT active FROM picklist_value WHERE id = $1`, [id]),
    );
    expect(rows.rowCount).toBe(1);
    expect(rows.rows[0].active).toBe(false);
  });

  it('FR-12.4: filter types come back for the shared ListQueryBuilder', async () => {
    const types = await asUser(admin, () => customFields.filterTypesFor('lead'));
    expect(types.employee_count).toBe('numeric');
    expect(types.industry_pick).toBe('text');
  });

  it('FR-12.4: retiring a field stops validation accepting it', async () => {
    const id = await asUser(admin, () =>
      customFields.create({
        objectType: 'contact',
        key: 'temp_field',
        label: 'Temp',
        fieldType: 'text',
      }),
    );

    await expect(
      asUser(admin, () => customFields.validate('contact', { temp_field: 'x' })),
    ).resolves.toEqual({ temp_field: 'x' });

    await asUser(admin, () => customFields.deactivate(id as Uuid));

    await expect(
      asUser(admin, () => customFields.validate('contact', { temp_field: 'x' })),
    ).rejects.toThrow(ValidationError);
  });

  // --- FR-16.1 every configuration change is audited ---------------------

  it('FR-16.1: creating a custom field writes an audit entry', async () => {
    const id = await asUser(admin, () =>
      customFields.create({
        objectType: 'lead',
        key: 'audited_field',
        label: 'Audited',
        fieldType: 'text',
      }),
    );

    const rows = await asSuperuser((client) =>
      client.query(
        `SELECT action, actor_id, after FROM audit_event
          WHERE object_type = 'custom_field_definition' AND object_id = $1`,
        [id],
      ),
    );

    expect(rows.rowCount).toBe(1);
    expect(rows.rows[0].action).toBe('create');
    expect(rows.rows[0].actor_id).toBe(admin);
    expect(rows.rows[0].after.key).toBe('audited_field');
  });

  it('FR-16.1: adding a picklist value writes an audit entry', async () => {
    const id = await asUser(admin, () =>
      configuration.addPicklistValue('loss_reason', {
        value: 'budget_cut',
        label: 'Budget cut',
      }),
    );

    const rows = await asSuperuser((client) =>
      client.query(
        `SELECT action, actor_id FROM audit_event
          WHERE object_type = 'picklist_value' AND object_id = $1`,
        [id],
      ),
    );
    expect(rows.rowCount).toBe(1);
    expect(rows.rows[0].actor_id).toBe(admin);
  });

  it('FR-16.1: setting an FX rate writes an audit entry', async () => {
    const id = await asUser(admin, () =>
      configuration.setRate('GBP', 112.5, '2026-02-01'),
    );

    const rows = await asSuperuser((client) =>
      client.query(
        `SELECT after FROM audit_event
          WHERE object_type = 'currency_rate' AND object_id = $1`,
        [id],
      ),
    );
    expect(rows.rowCount).toBe(1);
    expect(Number(rows.rows[0].after.rateToInr)).toBe(112.5);
  });

  // --- FR-02.8 business hours, FR-04.2 currency --------------------------

  it('FR-02.8: India is seeded Mon–Sat 09:30–18:30 per FRD Appendix B', async () => {
    const week = await asUser(admin, () =>
      configuration.businessHoursFor('01900000-0003-7000-8000-000000000001'),
    );

    expect(week).toHaveLength(6);
    expect(week[0]?.dayOfWeek).toBe(1);
    expect(week[0]?.opensAt).toBe('09:30:00');
    expect(week[0]?.closesAt).toBe('18:30:00');
    // Saturday is a working day in India and not in the UAE — the reason this
    // is per-territory data and not a constant.
    expect(week.some((day) => day.dayOfWeek === 6)).toBe(true);
  });

  it('FR-02.8: UAE is seeded Mon–Fri 09:00–18:00 per FRD Appendix B', async () => {
    const week = await asUser(admin, () =>
      configuration.businessHoursFor('01900000-0003-7000-8000-000000000002'),
    );

    expect(week).toHaveLength(5);
    expect(week[0]?.opensAt).toBe('09:00:00');
    expect(week.some((day) => day.dayOfWeek === 6)).toBe(false);
  });

  it('FR-16.1: business hours can be changed and the change is audited', async () => {
    const territory = '01900000-0003-7000-8000-000000000003' as Uuid;
    await asUser(admin, () =>
      configuration.setBusinessHours(territory, [
        { dayOfWeek: 1, opensAt: '08:00', closesAt: '16:00' },
        { dayOfWeek: 2, opensAt: '08:00', closesAt: '16:00' },
      ]),
    );

    const week = await asUser(admin, () =>
      configuration.businessHoursFor(territory),
    );
    expect(week).toHaveLength(2);
    expect(week[0]?.opensAt).toBe('08:00:00');

    const rows = await asSuperuser((client) =>
      client.query(
        `SELECT after FROM audit_event
          WHERE object_type = 'business_hours' AND object_id = $1`,
        [territory],
      ),
    );
    expect(rows.rowCount).toBeGreaterThanOrEqual(1);
  });

  it('FR-16.1: closing before opening is refused', async () => {
    await expect(
      asUser(admin, () =>
        configuration.setBusinessHours(
          '01900000-0003-7000-8000-000000000004' as Uuid,
          [{ dayOfWeek: 1, opensAt: '18:00', closesAt: '09:00' }],
        ),
      ),
    ).rejects.toThrow(ValidationError);
  });

  it('FR-04.2: INR is the base and needs no rate row', async () => {
    expect(await asUser(admin, () => configuration.rateFor('INR', '2026-06-01'))).toBe(1);
  });

  it('FR-04.2: a rate lookup uses the rate effective on that date, not the newest', async () => {
    // A deal closed in March must keep converting at March's rate however many
    // times it is re-read.
    await asUser(admin, () => configuration.setRate('AED', 25.5, '2026-06-01'));

    expect(await asUser(admin, () => configuration.rateFor('AED', '2026-03-01'))).toBe(24);
    expect(await asUser(admin, () => configuration.rateFor('AED', '2026-07-01'))).toBe(25.5);
  });

  it('FR-04.2: an unknown currency is refused rather than defaulting to 1', async () => {
    // Falling back to 1.0 would record an AED deal as INR and understate the
    // pipeline by 24x.
    await expect(
      asUser(admin, () => configuration.rateFor('JPY', '2026-06-01')),
    ).rejects.toThrow(ValidationError);
  });

  // --- FR-04.1 pipelines --------------------------------------------------

  it('FR-04.1: the three default pipelines are seeded', async () => {
    const all = await asUser(admin, () => pipelines.list());
    expect(all.map((p) => p.key).sort()).toEqual([
      'medroworks',
      'renewal',
      'services',
    ]);
  });

  it('FR-04.1: the Services pipeline has the FRD stages, order and probabilities', async () => {
    const services = await asUser(admin, () => pipelines.byKey('services'));

    expect(services.stages.map((s) => s.name)).toEqual([
      'Discovery',
      'Scoping',
      'Proposal Sent',
      'Negotiation',
      'Verbal Yes',
      'Closed Won',
      'Closed Lost',
    ]);
    expect(services.stages.map((s) => s.probability)).toEqual([
      10, 25, 45, 65, 85, 100, 0,
    ]);
  });

  it('FR-04.1: the MedroWorks pipeline matches the FRD', async () => {
    const mw = await asUser(admin, () => pipelines.byKey('medroworks'));
    expect(mw.stages.map((s) => s.probability)).toEqual([10, 25, 40, 60, 80, 100, 0]);
    expect(mw.stages[0]?.name).toBe('Trial / Demo Booked');
  });

  it('FR-04.1: the Renewal pipeline matches the FRD', async () => {
    const renewal = await asUser(admin, () => pipelines.byKey('renewal'));
    expect(renewal.stages.map((s) => s.probability)).toEqual([70, 75, 85, 100, 0]);
  });

  it('FR-04.4: trial stages rot at 7 days and services at 14, per Appendix B', async () => {
    const services = await asUser(admin, () => pipelines.byKey('services'));
    const mw = await asUser(admin, () => pipelines.byKey('medroworks'));

    expect(services.stages[0]?.stagnationDays).toBe(14);
    expect(mw.stages[0]?.stagnationDays).toBe(7);
  });

  it('FR-04.1: stages carry the exit criteria a stage move will be checked against', async () => {
    const services = await asUser(admin, () => pipelines.byKey('services'));
    const proposal = services.stages.find((s) => s.key === 'proposal_sent');

    expect(proposal?.requiredFields).toContain('amount');
    expect(proposal?.requiredFields).toContain('expected_close');
    expect(Array.isArray(proposal?.checklist)).toBe(true);
  });

  it('FR-04.1: closed stages derive won and lost, so status cannot disagree', async () => {
    const services = await asUser(admin, () => pipelines.byKey('services'));
    expect(services.stages.find((s) => s.key === 'closed_won')?.kind).toBe('won');
    expect(services.stages.find((s) => s.key === 'closed_lost')?.kind).toBe('lost');
  });

  it('FR-04.1: an added stage appears on the board immediately', async () => {
    await asUser(admin, () =>
      pipelines.addStage('services', {
        name: 'Legal Review',
        key: 'legal_review',
        position: 5,
        probability: 90,
        requiredFields: ['amount'],
        checklist: ['Contract with legal'],
      }),
    );

    const services = await asUser(admin, () => pipelines.byKey('services'));
    expect(services.stages.some((s) => s.key === 'legal_review')).toBe(true);
  });

  it('FR-04.1: adding a stage is audited', async () => {
    const id = await asUser(admin, () =>
      pipelines.addStage('services', {
        name: 'Audited Stage',
        key: 'audited_stage',
        position: 9,
        probability: 50,
      }),
    );

    const rows = await asSuperuser((client) =>
      client.query(
        `SELECT actor_id FROM audit_event WHERE object_type = 'stage' AND object_id = $1`,
        [id],
      ),
    );
    expect(rows.rowCount).toBe(1);
    expect(rows.rows[0].actor_id).toBe(admin);
  });

  it('FR-04.1: a probability outside 0–100 is refused', async () => {
    await expect(
      asUser(admin, () =>
        pipelines.addStage('services', {
          name: 'Impossible',
          key: 'impossible',
          position: 8,
          probability: 150,
        }),
      ),
    ).rejects.toThrow(ValidationError);
  });

  it('FR-04.1: a duplicate stage key in one pipeline is refused', async () => {
    await expect(
      asUser(admin, () =>
        pipelines.addStage('services', {
          name: 'Discovery Again',
          key: 'discovery',
          position: 1,
          probability: 10,
        }),
      ),
    ).rejects.toThrow(ConflictError);
  });
});
