import { pgTable, text, uuid } from 'drizzle-orm/pg-core';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import {
  ForbiddenError,
  HiddenFieldWriteError,
} from '../src/shared-kernel/errors/problem.js';
import { newId, type Uuid } from '../src/shared-kernel/ids/uuidv7.js';
import {
  buildListQuery,
  type ListQuerySpec,
} from '../src/shared-kernel/query/list-query.js';
import type { SecurityPrincipal } from '../src/shared-kernel/security/principal.js';
import {
  asSuperuser,
  asUser,
  buildHarness,
  ROLE,
  seedTeam,
  seedUser,
  type IdentityHarness,
} from './support/identity-fixture.js';

/**
 * FR-01.4 — RBAC with record-level and field-level restrictions.
 *
 * The acceptance criterion has two halves and both are tested here:
 *
 *   "Rep calling an API for another team's deal receives 403"  → the IDOR tests
 *   "hidden field is absent from API payload, not just UI"     → the mask tests
 *
 * These run against the REAL `lead` table. They used a stub before FR-02
 * existed; now that it does, the predicate is exercised against the rows it
 * actually protects, which is the only version of this test worth keeping.
 */
/**
 * The real lead table (FR-02 shipped it), not a stub.
 *
 * The stub existed so these tests could run before `lead` did. Now that the
 * table is real, the ACL predicate is exercised against the rows it will
 * actually protect — which is the only version of this test worth having.
 *
 * Only the columns the ACL and the mask touch are declared; the lead module
 * owns the full schema and this suite has no business knowing the rest.
 */
const leadTable = pgTable('lead', {
  id: uuid('id').primaryKey(),
  tenantId: uuid('tenant_id').notNull(),
  ownerId: uuid('owner_id'),
  ownerTeamId: uuid('owner_team_id'),
  company: text('company'),
  /** Stands in for deal margin — a field FRD 3.3 hides from a Rep. */
  competitor: text('competitor'),
});

describe.runIf(inject('containersAvailable'))('identity: RBAC', () => {
  let h: IdentityHarness;

  let teamA: Uuid;
  let teamB: Uuid;
  let repA: Uuid;
  let repA2: Uuid;
  let repB: Uuid;
  let manager: Uuid;
  let readOnly: Uuid;

  let leadOfRepA: Uuid;
  let leadOfRepA2: Uuid;
  let leadOfRepB: Uuid;

  beforeAll(async () => {
    h = buildHarness();

    teamA = await seedTeam('Team A');
    teamB = await seedTeam('Team B');

    repA = await seedUser({ email: 'rep.a@medro.test', roleId: ROLE.salesRep, teamId: teamA });
    repA2 = await seedUser({ email: 'rep.a2@medro.test', roleId: ROLE.salesRep, teamId: teamA });
    repB = await seedUser({ email: 'rep.b@medro.test', roleId: ROLE.salesRep, teamId: teamB });
    manager = await seedUser({ email: 'manager@medro.test', roleId: ROLE.salesManager });
    readOnly = await seedUser({ email: 'auditor@medro.test', roleId: ROLE.readOnly });

    leadOfRepA = newId();
    leadOfRepA2 = newId();
    leadOfRepB = newId();

    await asSuperuser(async (client) => {
      // The real lead table, seeded through SQL rather than the lead service:
      // this suite is about AccessService, and going through create() would
      // drag assignment, SLA and scoring into a test that cares about none of
      // them. The columns set are exactly the ones the ACL and mask read.
      for (const [id, owner, team, company] of [
        [leadOfRepA, repA, teamA, 'Acme'],
        [leadOfRepA2, repA2, teamA, 'Beta'],
        [leadOfRepB, repB, teamB, 'Gamma'],
      ] as const) {
        await client.query(
          `INSERT INTO lead
             (id, tenant_id, owner_id, owner_team_id, company, competitor,
              source_id, business_line, status)
           VALUES ($1, '01900000-0000-7000-8000-000000000001', $2, $3, $4,
                   'Keka',
                   '01900000-0011-7000-8000-000000000004', 'services', 'new')`,
          [id, owner, team, company],
        );
      }

      // A Rep may not see the competitor field — standing in for the deal
      // margin FRD 3.3 hides from a Rep.
      await client.query(
        `INSERT INTO field_permission
           (id, tenant_id, role_id, object_type, field_key, visibility, created_at, updated_at)
         VALUES ($1, '01900000-0000-7000-8000-000000000001', $2, 'lead', 'competitor', 'hidden', now(), now())
         ON CONFLICT DO NOTHING`,
        [newId(), ROLE.salesRep],
      );
    });
  });

  afterAll(async () => {
    await h.close();
  });

  async function principalOf(userId: Uuid): Promise<SecurityPrincipal> {
    const principal = await asUser(userId, () =>
      h.access.loadPrincipal(userId, newId()),
    );
    if (!principal) throw new Error(`no principal for ${userId}`);
    return principal;
  }

  // --- the capability check (TAD 2.5, check 1) ---------------------------

  it('FR-01.4: the seeded Rep role holds lead.read at team and lead.write at own', async () => {
    const principal = await principalOf(repA);
    expect(principal.permissions['lead.read']).toBe('team');
    expect(principal.permissions['lead.write']).toBe('own');
  });

  it('FR-01.4: a Manager holds the same capabilities at all scope, not as a bypass', async () => {
    const principal = await principalOf(manager);
    expect(principal.permissions['lead.read']).toBe('all');
    expect(principal.permissions['deal.reassign']).toBe('all');
  });

  it('FR-01.4: a Rep does not hold user.manage, and a Manager does not either', async () => {
    // FRD 3.3: "Manage users and roles" is Yes for Super Admin alone.
    expect((await principalOf(repA)).permissions['user.manage']).toBeUndefined();
    expect((await principalOf(manager)).permissions['user.manage']).toBeUndefined();
  });

  it('FR-01.4: a Read-only auditor can read and cannot write', async () => {
    const principal = await principalOf(readOnly);
    expect(principal.permissions['lead.read']).toBe('all');
    expect(principal.permissions['audit.read']).toBe('all');
    expect(principal.permissions['lead.write']).toBeUndefined();
  });

  it('FR-01.4: a missing capability is refused', async () => {
    const principal = await principalOf(readOnly);
    expect(() => h.access.requirePermission(principal, 'lead.write')).toThrow(
      ForbiddenError,
    );
  });

  // --- the record ACL (TAD 2.5, check 2) ---------------------------------

  const spec = (): ListQuerySpec => ({
    columns: { company: leadTable.company, id: leadTable.id },
    tiebreaker: leadTable.id,
    defaultSort: { field: 'company', direction: 'asc' },
  });

  async function listVisible(userId: Uuid): Promise<string[]> {
    const principal = await principalOf(userId);
    const predicate = h.access.recordAclPredicate(principal, 'lead.read', {
      ownerId: leadTable.ownerId,
      ownerTeamId: leadTable.ownerTeamId,
    });
    // Narrowed to this suite's own three rows.
    //
    // `manager` holds lead.read at `all` scope, so without this the assertion
    // would be "the manager sees every lead any other test file happened to
    // create" — which is true, and is a statement about the scheduler rather
    // than about the ACL. The predicate under test is still the one composed
    // above; this only bounds the fixture.
    const plan = buildListQuery(
      { filter: `id:in:${[leadOfRepA, leadOfRepA2, leadOfRepB].join('|')}` },
      spec(),
      predicate,
    );

    return asUser(userId, () =>
      h.db.read('lead.list', async ({ db }) => {
        const rows = await db
          .select({ company: leadTable.company })
          .from(leadTable)
          .where(plan.where)
          .orderBy(...plan.orderBy)
          .limit(plan.limit);
        // company is nullable on the real lead table (a lead may have only a
        // contact name), so the nulls are filtered rather than the signature
        // widened — this test is about which ROWS come back, not their shape.
        return rows
          .map((row) => row.company)
          .filter((company): company is string => company !== null);
      }),
    );
  }

  it('FR-01.4: a Rep list query returns their team and not other teams', async () => {
    const visible = await listVisible(repA);
    expect(visible.sort()).toEqual(['Acme', 'Beta']);
    expect(visible).not.toContain('Gamma');
  });

  it('FR-01.4: a Manager list query returns every record', async () => {
    const visible = await listVisible(manager);
    expect(visible.sort()).toEqual(['Acme', 'Beta', 'Gamma']);
  });

  it('FR-01.4: the ACL is a predicate, so the other team never reaches the page', async () => {
    // Filtering after the fact would page over rows the user may not see, and
    // the page counts alone would leak their existence.
    const principal = await principalOf(repA);
    const predicate = h.access.recordAclPredicate(principal, 'lead.read', {
      ownerId: leadTable.ownerId,
      ownerTeamId: leadTable.ownerTeamId,
    });
    expect(predicate).toBeDefined();

    const managerPredicate = h.access.recordAclPredicate(
      await principalOf(manager),
      'lead.read',
      { ownerId: leadTable.ownerId, ownerTeamId: leadTable.ownerTeamId },
    );
    // `all` composes nothing rather than a TRUE literal.
    expect(managerPredicate).toBeUndefined();
  });

  // --- IDOR (TAD 2.5, check 2 on a single record) ------------------------

  it("FR-01.4: IDOR — Rep A cannot READ Rep B's lead by id", async () => {
    // The attack a list predicate does not protect against: the caller already
    // knows the id, so there is no filter to forget — only the policy check.
    const principal = await principalOf(repA);
    const record = await asSuperuser((client) =>
      client
        .query(`SELECT owner_id, owner_team_id FROM lead WHERE id = $1`, [
          leadOfRepB,
        ])
        .then((result) => result.rows[0]),
    );

    expect(() =>
      h.access.assertRecordVisible(principal, 'lead.read', {
        ownerId: record.owner_id,
        ownerTeamId: record.owner_team_id,
      }),
    ).toThrow(ForbiddenError);
  });

  it("FR-01.4: IDOR — Rep A cannot UPDATE Rep B's lead by id", async () => {
    const principal = await principalOf(repA);
    const record = await asSuperuser((client) =>
      client
        .query(`SELECT owner_id, owner_team_id FROM lead WHERE id = $1`, [
          leadOfRepB,
        ])
        .then((result) => result.rows[0]),
    );

    // `lead.write` is held at `own`, so even a same-team record would fail —
    // and a different team certainly does.
    expect(() =>
      h.access.assertRecordVisible(principal, 'lead.write', {
        ownerId: record.owner_id,
        ownerTeamId: record.owner_team_id,
      }),
    ).toThrow(ForbiddenError);
  });

  it("FR-01.4: IDOR — Rep A CAN read a teammate's lead, because read is team-scoped", async () => {
    const principal = await principalOf(repA);
    expect(() =>
      h.access.assertRecordVisible(principal, 'lead.read', {
        ownerId: repA2,
        ownerTeamId: teamA,
      }),
    ).not.toThrow();
  });

  it('FR-02.11: a rep can open an unassigned lead — that queue is what they claim from', async () => {
    // Assignment can legitimately leave a lead owner-less: every candidate at
    // their cap, or a rule that routes to a queue. Hiding it made the rep who
    // had just created the lead unable to open it.
    const principal = await principalOf(repA);
    expect(() =>
      h.access.assertRecordVisible(principal, 'lead.read', { ownerId: null, ownerTeamId: null }),
    ).not.toThrow();
  });

  it('FR-01.4: an unassigned lead is still not WRITABLE at own scope', async () => {
    // Visible is not editable: claiming it is an assignment, not an edit.
    const principal = await principalOf(repA);
    expect(() =>
      h.access.assertRecordVisible(principal, 'lead.write', { ownerId: null, ownerTeamId: null }),
    ).toThrow(ForbiddenError);
  });

  it("FR-01.4: IDOR — Rep A cannot WRITE a teammate's lead, because write is own-scoped", async () => {
    // The read/write scope split is the point: covering for a colleague is
    // reading, not editing.
    const principal = await principalOf(repA);
    expect(() =>
      h.access.assertRecordVisible(principal, 'lead.write', {
        ownerId: repA2,
        ownerTeamId: teamA,
      }),
    ).toThrow(ForbiddenError);
  });

  it('FR-01.4: IDOR — a Manager may read any record by id', async () => {
    const principal = await principalOf(manager);
    expect(() =>
      h.access.assertRecordVisible(principal, 'lead.read', {
        ownerId: repB,
        ownerTeamId: teamB,
      }),
    ).not.toThrow();
  });

  // --- the field mask (TAD 2.5, check 3) ---------------------------------

  it('FR-01.4: a hidden field is ABSENT from the payload, not nulled', async () => {
    // The criterion is precise. A null would confirm the field exists and only
    // say its value is unknown.
    const principal = await principalOf(repA);
    const mask = await asUser(repA, () =>
      h.access.fieldMaskFor(principal, 'lead'),
    );

    const masked = mask.apply({ id: leadOfRepA, company: 'Acme', competitor: 'Keka' });

    expect(masked).toEqual({ id: leadOfRepA, company: 'Acme' });
    expect('competitor' in masked).toBe(false);
  });

  it('FR-01.4: a role with no restrictions sees the field', async () => {
    const principal = await principalOf(manager);
    const mask = await asUser(manager, () =>
      h.access.fieldMaskFor(principal, 'lead'),
    );

    expect(mask.hasRestrictions).toBe(false);
    expect(mask.apply({ company: 'Acme', competitor: 'Keka' })).toEqual({
      company: 'Acme',
      competitor: 'Keka',
    });
  });

  it('FR-01.4: writing a hidden field is refused as an unknown field, not a 403', async () => {
    // A 403 would confirm the field exists, which is what hiding it prevents.
    const principal = await principalOf(repA);
    const mask = await asUser(repA, () =>
      h.access.fieldMaskFor(principal, 'lead'),
    );

    expect(() => mask.assertWritable({ company: 'Acme', competitor: '10%' })).toThrow(
      HiddenFieldWriteError,
    );
    expect(() => mask.assertWritable({ company: 'Acme' })).not.toThrow();
  });

  it('FR-01.4: the mask also strips hidden custom fields', async () => {
    await asSuperuser((client) =>
      client.query(
        `INSERT INTO field_permission
           (id, tenant_id, role_id, object_type, field_key, visibility, created_at, updated_at)
         VALUES ($1, '01900000-0000-7000-8000-000000000001', $2, 'lead', 'cf.internal_note', 'hidden', now(), now())
         ON CONFLICT DO NOTHING`,
        [newId(), ROLE.salesRep],
      ),
    );

    const principal = await principalOf(repA);
    const mask = await asUser(repA, () =>
      h.access.fieldMaskFor(principal, 'lead'),
    );

    const masked = mask.apply({
      company: 'Acme',
      customFields: { internal_note: 'do not show', region: 'APAC' },
    });

    expect(masked.customFields).toEqual({ region: 'APAC' });
  });
});
