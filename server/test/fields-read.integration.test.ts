import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { inject } from 'vitest';
import { ZodError } from 'zod';
import type { Pool } from 'pg';
import { AuditWriter } from '../src/shared-kernel/audit/audit.writer.js';
import { createPool } from '../src/shared-kernel/db/pools.js';
import { TenantDb } from '../src/shared-kernel/db/tenant-db.js';
import { newId, type Uuid } from '../src/shared-kernel/ids/uuidv7.js';
import type { SecurityPrincipal } from '../src/shared-kernel/security/principal.js';
import { FieldsController } from '../src/modules/admin/internal/http/fields.controller.js';
import { CustomFieldService } from '../src/modules/admin/internal/service/custom-field.service.js';
import { AccessService } from '../src/modules/identity/index.js';
import { asSuperuser, asUser, ROLE, seedUser } from './support/identity-fixture.js';

/**
 * `GET /api/v1/fields` — the read every form uses to render custom fields.
 *
 * FR-12.4: an admin-defined field reaches the form with no deployment.
 * FR-01.4: the caller's field mask still applies — hidden is absent, read-only is flagged.
 */
describe.runIf(inject('containersAvailable'))('admin: field definitions for rendering', () => {
  let pool: Pool;
  let controller: FieldsController;
  let customFields: CustomFieldService;
  let access: AccessService;
  let admin: Uuid;
  let rep: Uuid;
  const suffix = newId().slice(-6).replace(/-/g, '');
  const key = (name: string) => `fr_${name}_${suffix}`;

  async function principalOf(userId: Uuid): Promise<SecurityPrincipal> {
    const principal = await asUser(userId, () => access.loadPrincipal(userId, newId()));
    if (!principal) throw new Error(`no principal for ${userId}`);
    return principal;
  }

  beforeAll(async () => {
    pool = createPool({ connectionString: inject('databaseUrl'), role: 'app', runtime: 'web' });
    const db = new TenantDb(pool);
    customFields = new CustomFieldService(db, new AuditWriter());
    access = new AccessService(db);
    controller = new FieldsController(customFields, access);

    admin = await seedUser({ email: `fields.admin.${suffix}@medro.test`, roleId: ROLE.superAdmin });
    rep = await seedUser({ email: `fields.rep.${suffix}@medro.test`, roleId: ROLE.salesRep });

    await asUser(admin, async () => {
      await customFields.create({ objectType: 'lead', key: key('tier'), label: 'Tier', fieldType: 'text', helpText: 'Commercial tier' });
      await customFields.create({ objectType: 'lead', key: key('margin'), label: 'Margin', fieldType: 'number' });
      await customFields.create({ objectType: 'lead', key: key('region'), label: 'Region', fieldType: 'text' });
      const retired = await customFields.create({ objectType: 'lead', key: key('retired'), label: 'Retired', fieldType: 'text' });
      await customFields.deactivate(retired as Uuid);
    });

    await asSuperuser(async (client) => {
      for (const [field, visibility] of [[key('margin'), 'hidden'], [key('region'), 'read']] as const) {
        await client.query(
          `INSERT INTO field_permission (id, tenant_id, role_id, object_type, field_key, visibility, created_at, updated_at)
           VALUES ($1, '01900000-0000-7000-8000-000000000001', $2, 'lead', $3, $4, now(), now())`,
          [newId(), ROLE.salesRep, `cf.${field}`, visibility],
        );
      }
    });
  });

  afterAll(async () => {
    await pool.end();
  });

  it('FR-12.4: an active definition is readable by a user without field.configure, with its help text', async () => {
    const principal = await principalOf(rep);
    const fields = await asUser(rep, () => controller.list(principal, { objectType: 'lead' }));
    const tier = fields.find((field) => field.key === key('tier'));
    expect(tier).toMatchObject({ label: 'Tier', fieldType: 'text', helpText: 'Commercial tier', readOnly: false });
    expect(tier).not.toHaveProperty('active');
  });

  it('FR-01.4: a field hidden from the role is absent from the list', async () => {
    const principal = await principalOf(rep);
    const keys = (await asUser(rep, () => controller.list(principal, { objectType: 'lead' }))).map((field) => field.key);
    expect(keys).not.toContain(key('margin'));
  });

  it('FR-01.4: a read-only field is listed and flagged read-only', async () => {
    const principal = await principalOf(rep);
    const fields = await asUser(rep, () => controller.list(principal, { objectType: 'lead' }));
    expect(fields.find((field) => field.key === key('region'))?.readOnly).toBe(true);
  });

  it('FR-01.4: the mask is per role — an admin sees every active field, none read-only', async () => {
    const principal = await principalOf(admin);
    const fields = await asUser(admin, () => controller.list(principal, { objectType: 'lead' }));
    const mine = fields.filter((field) => field.key.endsWith(suffix));
    expect(mine.map((field) => field.key).sort()).toEqual([key('margin'), key('region'), key('tier')].sort());
    expect(mine.every((field) => field.readOnly === false)).toBe(true);
  });

  it('FR-12.4: a retired definition is not offered to forms', async () => {
    const principal = await principalOf(admin);
    const keys = (await asUser(admin, () => controller.list(principal, { objectType: 'lead' }))).map((field) => field.key);
    expect(keys).not.toContain(key('retired'));
  });

  it('NFR-04: the object type is required', async () => {
    const principal = await principalOf(rep);
    await expect(asUser(rep, () => controller.list(principal, {}))).rejects.toThrow(ZodError);
  });
});
