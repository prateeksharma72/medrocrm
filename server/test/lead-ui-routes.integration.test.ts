import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { inject } from 'vitest';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { newId } from '../src/shared-kernel/ids/uuidv7.js';
import { ROLE, SEEDED_TENANT, seedUser } from './support/identity-fixture.js';

/**
 * The read and edit routes the Leads screens need, through the real HTTP stack.
 *
 * FR-02.1 inline edit · FR-02.4 duplicates on a record · FR-02.6 picklist values
 * for the Unqualified reason · FR-02.7 the people directory for owner pickers ·
 * FR-02.15 tags. Every one is checked against a rep as well as an admin,
 * because the point of each route is that ordinary users can use it without
 * seeing more than they should (TAD 2.5).
 */
const PASSWORD = 'Correct-Horse-Battery-9!';

describe.runIf(inject('containersAvailable'))('lead UI routes', () => {
  let app: NestExpressApplication;
  let base: string;
  const suffix = newId().slice(-8);
  const tokens: Record<'admin' | 'repA' | 'repB', string> = { admin: '', repA: '', repB: '' };
  const ids: Record<'admin' | 'repA' | 'repB', string> = { admin: '', repA: '', repB: '' };
  let sourceId: string;

  const call = async <T = unknown>(who: keyof typeof tokens, method: string, path: string, body?: unknown) => {
    const response = await fetch(`${base}${path}`, {
      method,
      headers: {
        authorization: `Bearer ${tokens[who]}`,
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const text = await response.text();
    return { status: response.status, body: (text ? JSON.parse(text) : undefined) as T };
  };

  async function createLead(email: string, company: string): Promise<string> {
    const created = await call<{ leadId?: string; blocked?: boolean }>('admin', 'POST', '/leads', {
      firstName: 'Dup',
      lastName: `Check ${suffix}`,
      company,
      emails: [email],
      sourceId,
      businessLine: 'services',
      createAnyway: true,
    });
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    return created.body.leadId!;
  }

  beforeAll(async () => {
    Object.assign(process.env, {
      NODE_ENV: 'test',
      MEDRO_ROLE: 'web',
      DATABASE_URL: inject('databaseUrl'),
      DATABASE_MIGRATE_URL: inject('migrateUrl'),
      DATABASE_RELAY_URL: inject('relayUrl'),
      REDIS_URL: inject('redisUrl'),
      JWT_SECRET: 'lead-ui-suite-secret-that-is-long-enough-0000',
      DEFAULT_TENANT_ID: SEEDED_TENANT,
      RATE_LIMIT_PER_IP_PER_MINUTE: '100000',
      RATE_LIMIT_PER_TOKEN_PER_MINUTE: '100000',
      SMTP_HOST: '',
    });

    const { createWebApp } = await import('../src/bootstrap/web.js');
    app = await createWebApp();
    await app.listen(0, '127.0.0.1');
    base = `${await app.getUrl()}/api/v1`.replace('[::1]', '127.0.0.1');

    const people = [
      ['admin', ROLE.superAdmin],
      ['repA', ROLE.salesRep],
      ['repB', ROLE.salesRep],
    ] as const;
    for (const [who, roleId] of people) {
      // The fixture names a user after the local part of their email.
      const email = `lead.ui.${who.toLowerCase()}.${suffix}@medro.test`;
      ids[who] = await seedUser({ email, roleId, password: PASSWORD });
      const login = await fetch(`${base}/auth/login`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ email, password: PASSWORD }),
      });
      expect(login.status).toBe(200);
      tokens[who] = ((await login.json()) as { accessToken: string }).accessToken;
    }

    const sources = await call<Array<{ id: string }>>('admin', 'GET', '/admin/lead/sources');
    sourceId = sources.body[0]!.id;
  }, 180_000);

  afterAll(async () => {
    await app?.close();
  });

  // --- FR-02.7 directory -----------------------------------------------------

  it('FR-02.7: any user can read the people directory, and it carries no email', async () => {
    const directory = await call<Array<Record<string, unknown>>>('repA', 'GET', '/users/directory');
    expect(directory.status).toBe(200);
    const admin = directory.body.find((user) => user.id === ids.admin);
    expect(admin).toMatchObject({ fullName: `lead.ui.admin.${suffix}`, roleKey: 'super_admin' });
    expect(admin).not.toHaveProperty('email');
    expect(admin).not.toHaveProperty('lastLoginAt');
  });

  it('FR-01.4: the full user list stays admin-only', async () => {
    expect((await call('repA', 'GET', '/users')).status).toBe(403);
  });

  // --- FR-02.6 picklist values -----------------------------------------------

  it('FR-02.6: a rep can read the Unqualified reasons', async () => {
    const values = await call<Array<{ value: string }>>('repA', 'GET', '/picklists/unqualified_reason/values');
    expect(values.status).toBe(200);
    expect(values.body.map((value) => value.value)).toContain('not_icp');
  });

  it('NFR-04: a malformed picklist key is a 400 and an unknown one a 404', async () => {
    expect((await call('repA', 'GET', '/picklists/Not-A-Key/values')).status).toBe(400);
    expect((await call('repA', 'GET', '/picklists/no_such_list/values')).status).toBe(404);
  });

  // --- FR-02.15 tags ---------------------------------------------------------

  it('FR-02.15: tags are listed for a rep, and "tags" is not mistaken for a lead id', async () => {
    const name = `ui-tag-${suffix}`;
    expect((await call('admin', 'POST', '/leads/tags', { name })).status).toBe(201);
    const tags = await call<Array<{ name: string }>>('repA', 'GET', '/leads/tags');
    expect(tags.status).toBe(200);
    expect(tags.body.map((tag) => tag.name)).toContain(name);
  });

  // --- FR-02.1 inline edit ---------------------------------------------------

  it('FR-02.1: the record includes every email, phone and tag', async () => {
    const id = await createLead(`record.${suffix}@acme-record.test`, `Record Co ${suffix}`);
    const record = await call<{ emails: string[]; phones: string[]; tags: unknown[] }>('admin', 'GET', `/leads/${id}`);
    expect(record.status).toBe(200);
    expect(record.body.emails).toEqual([`record.${suffix}@acme-record.test`]);
    expect(record.body.phones).toEqual([]);
    expect(Array.isArray(record.body.tags)).toBe(true);
  });

  it('FR-02.1: the owner edits a field inline, and the change is in the field history', async () => {
    const id = await createLead(`inline.${suffix}@acme-inline.test`, `Inline Co ${suffix}`);
    expect((await call('admin', 'POST', `/leads/${id}/reassign`, { ownerId: ids.repA })).status).toBe(204);

    const edited = await call<{ company: string }>('repA', 'PATCH', `/leads/${id}`, { company: `Renamed ${suffix}` });
    expect(edited.status).toBe(200);
    expect(edited.body.company).toBe(`Renamed ${suffix}`);

    const history = await call<Array<{ field: string; to: unknown }>>('admin', 'GET', `/admin/audit/field-history/lead/${id}`);
    expect(history.body.some((change) => change.field === 'company' && change.to === `Renamed ${suffix}`)).toBe(true);
  });

  it('FR-02.1: a rep cannot edit a lead they do not own', async () => {
    const id = await createLead(`guarded.${suffix}@acme-guarded.test`, `Guarded Co ${suffix}`);
    expect((await call('admin', 'POST', `/leads/${id}/reassign`, { ownerId: ids.repB })).status).toBe(204);
    const attempt = await call('repA', 'PATCH', `/leads/${id}`, { company: 'Hijacked' });
    expect([403, 404]).toContain(attempt.status);
  });

  it('NFR-04: inline edit refuses fields with rules of their own, and an empty patch', async () => {
    const id = await createLead(`strict.${suffix}@acme-strict.test`, `Strict Co ${suffix}`);
    expect((await call('admin', 'PATCH', `/leads/${id}`, { status: 'converted' })).status).toBe(400);
    expect((await call('admin', 'PATCH', `/leads/${id}`, { ownerId: ids.repA })).status).toBe(400);
    expect((await call('admin', 'PATCH', `/leads/${id}`, {})).status).toBe(400);
  });

  // --- FR-02.4 duplicates on a record ---------------------------------------

  it('FR-02.4: a record lists the leads that share its email, strongest first', async () => {
    const email = `twin.${suffix}@acme-twin.test`;
    const first = await createLead(email, `Twin Co ${suffix}`);
    const second = await createLead(email, `Twin Co ${suffix}`);

    const duplicates = await call<Array<{ leadId: string; reason: string }>>('admin', 'GET', `/leads/${first}/duplicates`);
    expect(duplicates.status).toBe(200);
    expect(duplicates.body[0]).toMatchObject({ leadId: second, reason: 'email' });
    expect(duplicates.body.map((candidate) => candidate.leadId)).not.toContain(first);
  });

  it('FR-02.4 / TAD 2.5: a duplicate the caller may not see is left out entirely', async () => {
    const email = `hidden.${suffix}@acme-hidden.test`;
    const mine = await createLead(email, `Hidden Co ${suffix}`);
    const theirs = await createLead(email, `Hidden Co ${suffix}`);
    expect((await call('admin', 'POST', `/leads/${mine}/reassign`, { ownerId: ids.repA })).status).toBe(204);
    expect((await call('admin', 'POST', `/leads/${theirs}/reassign`, { ownerId: ids.repB })).status).toBe(204);

    const asRepA = await call<Array<{ leadId: string }>>('repA', 'GET', `/leads/${mine}/duplicates`);
    expect(asRepA.status).toBe(200);
    expect(asRepA.body.map((candidate) => candidate.leadId)).not.toContain(theirs);

    const asAdmin = await call<Array<{ leadId: string }>>('admin', 'GET', `/leads/${mine}/duplicates`);
    expect(asAdmin.body.map((candidate) => candidate.leadId)).toContain(theirs);
  });

  // --- FR-02.4 live check while creating --------------------------------------

  type CheckBody = { duplicates: Array<{ leadId: string; reason: string }>; hiddenBlocking: number; canCreateAnyway: boolean };

  it('FR-02.4: the live check names a visible duplicate before anything is saved, with the same normalisation', async () => {
    const email = `live.${suffix}@acme-live.test`;
    const existing = await createLead(email, `Live Co ${suffix}`);

    const check = await call<CheckBody>('admin', 'POST', '/leads/duplicate-check', { emails: [`  ${email.toUpperCase()} `] });
    expect(check.status).toBe(200);
    expect(check.body.duplicates[0]).toMatchObject({ leadId: existing, reason: 'email' });
    expect(check.body.hiddenBlocking).toBe(0);
    expect(check.body.canCreateAnyway).toBe(true);
  });

  it('FR-02.4 / TAD 2.5: a blocking match on a lead the rep cannot see is counted, never named', async () => {
    const email = `secret.${suffix}@acme-secret.test`;
    const theirs = await createLead(email, `Secret Co ${suffix}`);
    expect((await call('admin', 'POST', `/leads/${theirs}/reassign`, { ownerId: ids.repB })).status).toBe(204);

    const check = await call<CheckBody>('repA', 'POST', '/leads/duplicate-check', { emails: [email] });
    expect(check.status).toBe(200);
    expect(check.body.duplicates.map((candidate) => candidate.leadId)).not.toContain(theirs);
    expect(JSON.stringify(check.body)).not.toContain('Secret Co');
    expect(check.body.hiddenBlocking).toBeGreaterThanOrEqual(1);
    expect(check.body.canCreateAnyway).toBe(false);
  });

  it('NFR-04: the live check refuses fields it does not compare', async () => {
    expect((await call('admin', 'POST', '/leads/duplicate-check', { emails: 'not-an-array' })).status).toBe(400);
  });
});
