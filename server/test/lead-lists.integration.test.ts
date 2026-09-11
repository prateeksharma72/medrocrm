import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { NotFoundError, ValidationError } from '../src/shared-kernel/errors/problem.js';
import { newId, type Uuid } from '../src/shared-kernel/ids/uuidv7.js';
import type { SecurityPrincipal } from '../src/shared-kernel/security/principal.js';
import {
  asSuperuser,
  asUser,
  ROLE,
  seedTeam,
  seedUser,
} from './support/identity-fixture.js';
import {
  buildLeadHarness,
  leadInput,
  SOURCE,
  type LeadHarness,
} from './support/lead-fixture.js';

/**
 * FR-02.11 (views), FR-02.15 (tags), FR-02.14 (bulk) and FR-02.2 (the inbound
 * webhook).
 */
describe.runIf(inject('containersAvailable'))('lead: lists, tags, inbound', () => {
  let h: LeadHarness;
  let team: Uuid;
  let rep: Uuid;
  let teammate: Uuid;
  let outsider: Uuid;
  let manager: Uuid;

  beforeAll(async () => {
    h = buildLeadHarness();
    team = await seedTeam('List Team');
    rep = await seedUser({
      email: 'list.rep@medro.test',
      roleId: ROLE.salesRep,
      teamId: team,
    });
    teammate = await seedUser({
      email: 'list.mate@medro.test',
      roleId: ROLE.salesRep,
      teamId: team,
    });
    outsider = await seedUser({
      email: 'list.outsider@medro.test',
      roleId: ROLE.salesRep,
    });
    manager = await seedUser({
      email: 'list.manager@medro.test',
      roleId: ROLE.salesManager,
    });
  });

  afterAll(async () => {
    await h.close();
  });

  // --- FR-02.11 views -----------------------------------------------------

  it('FR-02.11: the six built-in views are available to every user', async () => {
    const views = await asUser(rep, async () =>
      h.lists.listViews(await principalOf(rep)),
    );

    expect(views.filter((view) => view.isSystem).map((view) => view.key).sort()).toEqual([
      'hot',
      'my_leads',
      'nurture',
      'sla_at_risk',
      'team_leads',
      'unassigned',
    ]);
  });

  it('FR-02.11: My Leads resolves $me to the caller', async () => {
    const mine = await ownedLead(rep, 'My Own Lead');
    await ownedLead(teammate, 'Not Mine');

    const principal = await principalOf(rep);
    const page = await asUser(rep, () =>
      h.lists.list(principal, { viewKey: 'my_leads' }),
    );

    const ids = page.items.map((row) => row.id);
    expect(ids).toContain(mine);
    expect(page.items.every((row) => row.ownerId === rep)).toBe(true);
  });

  it('FR-02.11: Team Leads shows a teammate but not an outsider', async () => {
    const mateLead = await ownedLead(teammate, 'Teammate Lead');
    const outsiderLead = await ownedLead(outsider, 'Outsider Lead');

    const principal = await principalOf(rep);
    const page = await asUser(rep, () =>
      h.lists.list(principal, { viewKey: 'team_leads' }),
    );

    const ids = page.items.map((row) => row.id);
    expect(ids).toContain(mateLead);
    expect(ids).not.toContain(outsiderLead);
  });

  it('FR-02.11: Unassigned shows only leads with no owner', async () => {
    const unowned = newId();
    await asSuperuser((client) =>
      client.query(
        `INSERT INTO lead (id, tenant_id, company, source_id, business_line, status)
         VALUES ($1, '01900000-0000-7000-8000-000000000001', 'Nobody Owns Me', $2, 'services', 'new')`,
        [unowned, SOURCE.website],
      ),
    );

    const principal = await principalOf(manager);
    const page = await asUser(manager, () =>
      h.lists.list(principal, { viewKey: 'unassigned' }),
    );

    expect(page.items.map((row) => row.id)).toContain(unowned);
    expect(page.items.every((row) => row.ownerId === null)).toBe(true);
  });

  it('FR-02.11: Hot shows leads at or above the Appendix B threshold of 60', async () => {
    const hot = await ownedLead(manager, 'Hot Prospect');
    await asSuperuser((client) =>
      client.query(`UPDATE lead SET score = 75 WHERE id = $1`, [hot]),
    );

    const principal = await principalOf(manager);
    const page = await asUser(manager, () =>
      h.lists.list(principal, { viewKey: 'hot' }),
    );

    expect(page.items.map((row) => row.id)).toContain(hot);
    expect(page.items.every((row) => row.score >= 60)).toBe(true);
  });

  it('FR-02.11: SLA at risk shows leads awaiting first touch with a deadline', async () => {
    const atRisk = await ownedLead(manager, 'At Risk Co');
    await asSuperuser((client) =>
      client.query(
        `UPDATE lead SET sla_due_at = now() + interval '1 hour',
                         sla_first_touch_at = NULL
          WHERE id = $1`,
        [atRisk],
      ),
    );

    const principal = await principalOf(manager);
    const page = await asUser(manager, () =>
      h.lists.list(principal, { viewKey: 'sla_at_risk' }),
    );

    expect(page.items.map((row) => row.id)).toContain(atRisk);
    expect(page.items.every((row) => row.slaFirstTouchAt === null)).toBe(true);
  });

  it('FR-02.11: by-source filtering works through the shared filter DSL', async () => {
    const principal = await principalOf(manager);
    const page = await asUser(manager, () =>
      h.lists.list(principal, { filter: `source_id:eq:${SOURCE.website}` }),
    );
    expect(page.items.every((row) => row.sourceId === SOURCE.website)).toBe(true);
  });

  it('FR-02.11: a user can save a custom view and read it back', async () => {
    const principal = await principalOf(rep);

    await asUser(rep, () =>
      h.lists.saveView(principal, {
        key: 'my_hot_services',
        name: 'My hot services leads',
        filter: 'score:gte:40,business_line:eq:services',
        sort: '-score',
      }),
    );

    const views = await asUser(rep, () => h.lists.listViews(principal));
    const saved = views.find((view) => view.key === 'my_hot_services');

    expect(saved).toBeDefined();
    expect(saved?.isSystem).toBe(false);
    // "Saved view persists across sessions and devices" — it is a row, not
    // browser state.
    expect(saved?.filter).toBe('score:gte:40,business_line:eq:services');
  });

  it('FR-02.11: another user does not see a personal view', async () => {
    const principal = await principalOf(teammate);
    const views = await asUser(teammate, () => h.lists.listViews(principal));
    expect(views.some((view) => view.key === 'my_hot_services')).toBe(false);
  });

  it('FR-02.11: a view with an invalid filter is refused at save time', async () => {
    // Better than accepting it and failing every time the view is opened.
    const principal = await principalOf(rep);
    await expect(
      asUser(rep, () =>
        h.lists.saveView(principal, {
          key: 'broken_view',
          name: 'Broken',
          filter: 'no_such_column:eq:1',
        }),
      ),
    ).rejects.toThrow(ValidationError);
  });

  it('FR-02.11: a built-in view cannot be deleted', async () => {
    const principal = await principalOf(rep);
    await expect(
      asUser(rep, () => h.lists.deleteView(principal, 'my_leads')),
    ).rejects.toThrow(NotFoundError);
  });

  it('FR-01.4: a list never shows a lead outside the caller ACL', async () => {
    const outsiderLead = await ownedLead(outsider, 'Hidden From Rep');
    const principal = await principalOf(rep);

    const page = await asUser(rep, () =>
      h.lists.list(principal, { filter: 'company:like:Hidden From Rep' }),
    );
    expect(page.items).toHaveLength(0);
    expect(outsiderLead).toBeTruthy();
  });

  it('NFR-01: paging is keyset and the cursor walks forward without repeats', async () => {
    const principal = await principalOf(manager);

    const first = await asUser(manager, () => h.lists.list(principal, { limit: 5 }));
    expect(first.items).toHaveLength(5);
    expect(first.nextCursor).not.toBeNull();

    const second = await asUser(manager, () =>
      h.lists.list(principal, { limit: 5, cursor: first.nextCursor! }),
    );

    const firstIds = new Set(first.items.map((row) => row.id));
    expect(second.items.some((row) => firstIds.has(row.id))).toBe(false);
  });

  // --- FR-02.15 tags -------------------------------------------------------

  it('FR-02.15: a tag can be created and attached, then filtered on', async () => {
    const tagId = await asUser(manager, () => h.leads.createTag('enterprise', '#123456'));
    const tagged = await ownedLead(manager, 'Tagged Co');

    await asUser(manager, () => h.leads.addTag(tagged, tagId));

    const rows = await asSuperuser((client) =>
      client.query(`SELECT lead_id FROM lead_tag WHERE tag_id = $1`, [tagId]),
    );
    expect(rows.rows.map((row) => row.lead_id)).toContain(tagged);
  });

  it('FR-02.15: a duplicate tag name is refused', async () => {
    await expect(
      asUser(manager, () => h.leads.createTag('enterprise', null)),
    ).rejects.toThrow();
  });

  // --- FR-02.14 bulk -------------------------------------------------------

  it('FR-02.14: a bulk job records its total and starts queued', async () => {
    const ids = [
      await ownedLead(manager, 'Bulk One'),
      await ownedLead(manager, 'Bulk Two'),
      await ownedLead(manager, 'Bulk Three'),
    ];

    const { jobId, total } = await asUser(manager, () =>
      h.bulk.enqueue({ action: 'assign', leadIds: ids, params: { ownerId: rep } }),
    );

    expect(total).toBe(3);

    const status = await asUser(manager, () => h.bulk.status(jobId));
    expect(status.status).toBe('queued');
    expect(status.total).toBe(3);
  });

  it('FR-02.14: progress and partial failures are recorded per record', async () => {
    const good = await ownedLead(manager, 'Bulk Good');
    const ids = [good, newId()]; // the second does not exist

    const { jobId } = await asUser(manager, () =>
      h.bulk.enqueue({ action: 'assign', leadIds: ids, params: { ownerId: rep } }),
    );

    // Drive the worker's inner loop directly, so the test does not depend on
    // BullMQ delivery timing.
    const claimed = await asUser(manager, () => h.bulk.claim(jobId));
    expect(claimed).not.toBeNull();

    await asUser(manager, () =>
      h.bulk.recordOutcome(jobId, { leadId: good, ok: true }),
    );
    await asUser(manager, () =>
      h.bulk.recordOutcome(jobId, {
        leadId: ids[1]!,
        ok: false,
        reason: 'Lead does not exist.',
      }),
    );
    await asUser(manager, () => h.bulk.finish(jobId));

    const status = await asUser(manager, () => h.bulk.status(jobId));
    expect(status.status).toBe('completed');
    expect(status.succeeded).toBe(1);
    expect(status.failed).toBe(1);
    // "Partial failures listed" — with the reason, not just a count.
    expect(status.failures[0]?.reason).toContain('does not exist');
  });

  it('FR-02.14: claiming a job twice returns null, so a retry is safe', async () => {
    const ids = [await ownedLead(manager, 'Bulk Claim')];
    const { jobId } = await asUser(manager, () =>
      h.bulk.enqueue({ action: 'assign', leadIds: ids, params: { ownerId: rep } }),
    );

    expect(await asUser(manager, () => h.bulk.claim(jobId))).not.toBeNull();
    expect(await asUser(manager, () => h.bulk.claim(jobId))).toBeNull();
  });

  it('FR-02.14: an assign job with no owner is refused before it is queued', async () => {
    await expect(
      asUser(manager, () =>
        h.bulk.enqueue({ action: 'assign', leadIds: [newId()], params: {} }),
      ),
    ).rejects.toThrow(ValidationError);
  });

  it('FR-02.14: an empty selection is refused', async () => {
    await expect(
      asUser(manager, () => h.bulk.enqueue({ action: 'delete', leadIds: [] })),
    ).rejects.toThrow(ValidationError);
  });

  // --- FR-02.2 inbound webhook --------------------------------------------

  it('FR-02.2: a webhook submission creates exactly one lead with the raw payload', async () => {
    const { apiKey } = await asUser(manager, () =>
      h.inbound.createForm({
        name: 'Contact us',
        key: 'contact_us',
        sourceId: SOURCE.website,
        businessLine: 'services',
      }),
    );

    const form = await asUser(manager, () => h.inbound.formForApiKey(apiKey));
    const result = await asUser(manager, () =>
      h.inbound.receive(form, {
        externalId: 'submission-1',
        payload: {
          firstName: 'Priya',
          company: 'Webhook Corp',
          email: 'priya@webhookcorp.test',
          message: 'Please call me',
        },
      }),
    );

    expect(result.status).toBe('created');

    const row = await asSuperuser((client) =>
      client
        .query(`SELECT company, raw_payload FROM lead WHERE id = $1`, [result.leadId])
        .then((r) => r.rows[0]),
    );

    expect(row.company).toBe('Webhook Corp');
    // The original body is kept, including the field we do not map.
    expect(row.raw_payload.message).toBe('Please call me');
  });

  it('FR-10.2: replaying the same submission five times creates one lead', async () => {
    const { apiKey } = await asUser(manager, () =>
      h.inbound.createForm({
        name: 'Replay form',
        key: 'replay_form',
        sourceId: SOURCE.website,
        businessLine: 'services',
      }),
    );
    const form = await asUser(manager, () => h.inbound.formForApiKey(apiKey));

    const submission = {
      externalId: 'replayed-submission',
      payload: { company: 'Replay Ltd', email: 'replay@replayltd.test' },
    };

    const outcomes = [];
    for (let attempt = 0; attempt < 5; attempt += 1) {
      outcomes.push(await asUser(manager, () => h.inbound.receive(form, submission)));
    }

    expect(outcomes.filter((o) => o.status === 'created')).toHaveLength(1);
    expect(outcomes.filter((o) => o.status === 'duplicate')).toHaveLength(4);

    const leads = await asSuperuser((client) =>
      client.query(
        `SELECT count(*)::int AS total FROM lead_email WHERE email = 'replay@replayltd.test'`,
      ),
    );
    expect(leads.rows[0].total).toBe(1);
  });

  it('FR-02.16: a honeypot submission is accepted but never becomes a lead', async () => {
    const { apiKey } = await asUser(manager, () =>
      h.inbound.createForm({
        name: 'Spam target',
        key: 'spam_target',
        sourceId: SOURCE.website,
        businessLine: 'services',
      }),
    );
    const form = await asUser(manager, () => h.inbound.formForApiKey(apiKey));

    const result = await asUser(manager, () =>
      h.inbound.receive(form, {
        externalId: 'bot-submission',
        payload: {
          company: 'Spam Bot Ltd',
          email: 'bot@spambot.test',
          // The field a human never sees.
          company_website_2: 'http://spam.example',
        },
      }),
    );

    expect(result.status).toBe('rejected_spam');

    const leads = await asSuperuser((client) =>
      client.query(`SELECT count(*)::int AS total FROM lead WHERE company = 'Spam Bot Ltd'`),
    );
    expect(leads.rows[0].total).toBe(0);
  });

  it('FR-02.2: an unknown API key is refused', async () => {
    await expect(
      asUser(manager, () => h.inbound.formForApiKey('mwf_not-a-real-key')),
    ).rejects.toThrow();
  });

  it('FR-02.16: per-form routing skips the assignment rules', async () => {
    const { apiKey } = await asUser(manager, () =>
      h.inbound.createForm({
        name: 'Routed form',
        key: 'routed_form',
        sourceId: SOURCE.website,
        businessLine: 'services',
        ownerId: outsider,
      }),
    );
    const form = await asUser(manager, () => h.inbound.formForApiKey(apiKey));

    const result = await asUser(manager, () =>
      h.inbound.receive(form, {
        externalId: 'routed-1',
        payload: { company: 'Routed Ltd', email: 'routed@routedltd.test' },
      }),
    );

    const row = await asSuperuser((client) =>
      client
        .query(`SELECT owner_id FROM lead WHERE id = $1`, [result.leadId])
        .then((r) => r.rows[0]),
    );
    expect(row.owner_id).toBe(outsider);
  });

  it('FR-10.1: a failed submission is visible in the error queue and retryable', async () => {
    const { apiKey } = await asUser(manager, () =>
      h.inbound.createForm({
        name: 'Failing form',
        key: 'failing_form',
        sourceId: SOURCE.website,
        businessLine: 'services',
      }),
    );
    const form = await asUser(manager, () => h.inbound.formForApiKey(apiKey));

    // No name, no company and no channel: FR-02.1 refuses it.
    const result = await asUser(manager, () =>
      h.inbound.receive(form, {
        externalId: 'will-fail',
        payload: { message: 'nothing useful here' },
      }),
    );

    expect(result.status).toBe('failed');

    const failures = await asUser(manager, () => h.inbound.failures());
    const failure = failures.find((entry) => entry.externalId === 'will-fail');

    // The payload is still on disk for an admin to look at — which is the
    // whole reason landing precedes processing.
    expect(failure).toBeDefined();
    expect(failure?.lastError).toBeTruthy();

    // Retrying re-processes it (and fails again, since the payload is still
    // invalid) rather than doing nothing.
    const retried = await asUser(manager, () => h.inbound.process(failure!.id));
    expect(retried.status).toBe('failed');
  });

  async function ownedLead(owner: Uuid, company: string): Promise<string> {
    const result = await asUser(owner, () =>
      h.leads.create(leadInput({ company, ownerId: owner }), {
        createAnyway: true,
        canOverrideDuplicates: true,
      }),
    );
    if (!('leadId' in result)) throw new Error('blocked');
    return result.leadId;
  }

  async function principalOf(userId: Uuid): Promise<SecurityPrincipal> {
    const principal = await asUser(userId, () =>
      h.access.loadPrincipal(userId, newId()),
    );
    if (!principal) throw new Error('no principal');
    return principal;
  }
});
