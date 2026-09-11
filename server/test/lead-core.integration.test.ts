import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import {
  ForbiddenError,
  IllegalTransitionError,
  ValidationError,
} from '../src/shared-kernel/errors/problem.js';
import { newId, type Uuid } from '../src/shared-kernel/ids/uuidv7.js';
import {
  asSuperuser,
  asUser,
  ROLE,
  seedUser,
} from './support/identity-fixture.js';
import {
  buildLeadHarness,
  leadInput,
  SOURCE,
  TERRITORY,
  type LeadHarness,
} from './support/lead-fixture.js';

/**
 * FR-02.1 (create), FR-02.3 (source taxonomy), FR-02.4 (dedupe),
 * FR-02.6 (status lifecycle) and FR-02.5 (merge).
 */
describe.runIf(inject('containersAvailable'))('lead: core', () => {
  let h: LeadHarness;
  let rep: Uuid;
  let manager: Uuid;

  beforeAll(async () => {
    h = buildLeadHarness();
    rep = await seedUser({ email: 'lead.rep@medro.test', roleId: ROLE.salesRep });
    manager = await seedUser({
      email: 'lead.manager@medro.test',
      roleId: ROLE.salesManager,
    });
  });

  afterAll(async () => {
    await h.close();
  });

  // --- FR-02.1 mandatory fields -------------------------------------------

  it('FR-02.1: creates a lead with a company, a channel, a source and a line', async () => {
    const result = await asUser(rep, () => h.leads.create(leadInput()));
    expect('leadId' in result).toBe(true);
  });

  it('FR-02.1: save is blocked without a name OR a company', async () => {
    await expect(
      asUser(rep, () =>
        h.leads.create(leadInput({ company: null, firstName: null, lastName: null })),
      ),
    ).rejects.toThrow(ValidationError);
  });

  it('FR-02.1: a contact name alone satisfies the identity rule', async () => {
    const result = await asUser(rep, () =>
      h.leads.create(
        leadInput({ company: null, firstName: 'Priya', lastName: 'Sharma' }),
      ),
    );
    expect('leadId' in result).toBe(true);
  });

  it('FR-02.1: save is blocked with no email, phone or LinkedIn', async () => {
    await expect(
      asUser(rep, () =>
        h.leads.create(leadInput({ emails: [], phones: [], linkedinUrl: null })),
      ),
    ).rejects.toThrow(ValidationError);
  });

  it('FR-02.1: a phone alone satisfies the channel rule', async () => {
    const result = await asUser(rep, () =>
      h.leads.create(
        leadInput({ emails: [], phones: ['+91 98765 43299'], company: 'PhoneOnly Ltd' }),
      ),
    );
    expect('leadId' in result).toBe(true);
  });

  it('FR-02.1: a LinkedIn URL alone satisfies the channel rule', async () => {
    const result = await asUser(rep, () =>
      h.leads.create(
        leadInput({
          emails: [],
          linkedinUrl: 'https://linkedin.com/in/someone',
          company: 'LinkedInOnly Ltd',
        }),
      ),
    );
    expect('leadId' in result).toBe(true);
  });

  it('FR-02.1: the errors name the fields, so the form can attach them', async () => {
    try {
      await asUser(rep, () =>
        h.leads.create(
          leadInput({ company: null, firstName: null, lastName: null, emails: [] }),
        ),
      );
      expect.unreachable('should have thrown');
    } catch (error) {
      const fields = (error as ValidationError).fieldErrors ?? [];
      // Both problems reported at once rather than one submit at a time.
      expect(fields.map((entry) => entry.field).sort()).toEqual(['company', 'emails']);
    }
  });

  it('FR-02.1: an unparseable email is a different error from no email', async () => {
    try {
      await asUser(rep, () =>
        h.leads.create(leadInput({ emails: ['not-an-email'] })),
      );
      expect.unreachable('should have thrown');
    } catch (error) {
      const codes = ((error as ValidationError).fieldErrors ?? []).map((e) => e.code);
      expect(codes).toContain('invalid_email');
    }
  });

  it('FR-02.1: business line is stored as given', async () => {
    const result = await asUser(rep, () =>
      h.leads.create(
        leadInput({ businessLine: 'medroworks', company: 'HRMS Prospect' }),
      ),
    );
    if (!('leadId' in result)) throw new Error('blocked');

    const row = await asSuperuser((client) =>
      client
        .query(`SELECT business_line FROM lead WHERE id = $1`, [result.leadId])
        .then((r) => r.rows[0]),
    );
    expect(row.business_line).toBe('medroworks');
  });

  // --- FR-02.3 source taxonomy -------------------------------------------

  it('FR-02.3: the taxonomy is two levels and sub-sources point at a parent', async () => {
    const rows = await asSuperuser((client) =>
      client.query(
        `SELECT key, parent_id FROM lead_source WHERE key = 'outbound_apollo_uae'`,
      ),
    );
    expect(rows.rows[0].parent_id).toBe(SOURCE.outbound);
  });

  it('FR-02.3: a lead records both levels', async () => {
    const result = await asUser(rep, () =>
      h.leads.create(
        leadInput({ sourceId: SOURCE.apolloUae, subSourceId: null, company: 'Two Level' }),
      ),
    );
    if (!('leadId' in result)) throw new Error('blocked');

    const row = await asSuperuser((client) =>
      client
        .query(
          `SELECT s.key AS source, p.key AS parent
             FROM lead l
             JOIN lead_source s ON s.id = l.source_id
             LEFT JOIN lead_source p ON p.id = s.parent_id
            WHERE l.id = $1`,
          [result.leadId],
        )
        .then((r) => r.rows[0]),
    );

    expect(row.source).toBe('outbound_apollo_uae');
    expect(row.parent).toBe('outbound');
  });

  it('FR-02.3: a campaign is a single free-text field, not a UTM table', async () => {
    // FR-02.3's UTM capture is DEFERRED by the MVP scope; this is what remains.
    const result = await asUser(rep, () =>
      h.leads.create(leadInput({ campaign: 'spring-webinar', company: 'Campaign Co' })),
    );
    if (!('leadId' in result)) throw new Error('blocked');

    const row = await asSuperuser((client) =>
      client
        .query(`SELECT campaign FROM lead WHERE id = $1`, [result.leadId])
        .then((r) => r.rows[0]),
    );
    expect(row.campaign).toBe('spring-webinar');
  });

  // --- FR-02.4 duplicate detection ---------------------------------------

  it('FR-02.4: an existing email produces a duplicate warning, not a lead', async () => {
    const email = 'dupe.email@acme-dupe.test';
    await asUser(rep, () =>
      h.leads.create(leadInput({ emails: [email], company: 'Dupe Co' })),
    );

    const second = await asUser(rep, () =>
      h.leads.create(leadInput({ emails: [email], company: 'Dupe Co' })),
    );

    expect('blocked' in second).toBe(true);
    if (!('blocked' in second)) throw new Error('expected a block');
    expect(second.duplicates[0]?.reason).toBe('email');
    expect(second.duplicates[0]?.confidence).toBe(1);
  });

  it('FR-02.4: a normalised phone matches a differently formatted one', async () => {
    await asUser(rep, () =>
      h.leads.create(
        leadInput({
          emails: [],
          phones: ['+91 98765 11111'],
          company: 'Phone Dupe Co',
        }),
      ),
    );

    // Same number, local format. Storing it raw would find nothing.
    const second = await asUser(rep, () =>
      h.leads.create(
        leadInput({ emails: [], phones: ['09876511111'], company: 'Phone Dupe Co' }),
      ),
    );

    expect('blocked' in second).toBe(true);
    if (!('blocked' in second)) throw new Error('expected a block');
    expect(second.duplicates[0]?.reason).toBe('phone');
  });

  it('FR-02.4: a shared company domain is reported but does NOT block', async () => {
    // Five leads from one company is a good week, not a mistake. Blocking here
    // would train users to click through the warning.
    await asUser(rep, () =>
      h.leads.create(
        leadInput({ emails: ['first@domainmatch.test'], company: 'Domain Match Ltd' }),
      ),
    );

    const second = await asUser(rep, () =>
      h.leads.create(
        leadInput({ emails: ['second@domainmatch.test'], company: 'Domain Match Ltd' }),
      ),
    );

    expect('leadId' in second).toBe(true);
    if (!('leadId' in second)) throw new Error('expected a create');
    expect(
      second.duplicates.some((candidate) => candidate.reason === 'company_domain'),
    ).toBe(true);
  });

  it('FR-02.4: a fuzzy name+company match is found above the 0.6 threshold', async () => {
    await asUser(rep, () =>
      h.leads.create(
        leadInput({
          firstName: 'Priyanka',
          lastName: 'Sharma',
          company: 'Northwind Trading',
          emails: ['priyanka@northwind-a.test'],
        }),
      ),
    );

    const candidates = await asUser(rep, () =>
      h.dedupe.findCandidates({
        emails: [],
        phones: [],
        companyDomain: null,
        firstName: 'Priyanka',
        lastName: 'Sharmaa', // one-character typo
        company: 'Northwind Trading',
      }),
    );

    expect(
      candidates.some((entry) => entry.reason === 'fuzzy_name_company'),
    ).toBe(true);
  });

  it('FR-02.4: a different person at the same company is NOT a fuzzy match', async () => {
    // Requiring BOTH name and company over the threshold is what stops every
    // employee of one company matching each other.
    const candidates = await asUser(rep, () =>
      h.dedupe.findCandidates({
        emails: [],
        phones: [],
        companyDomain: null,
        firstName: 'Rajesh',
        lastName: 'Kumar',
        company: 'Northwind Trading',
      }),
    );

    expect(
      candidates.some((entry) => entry.reason === 'fuzzy_name_company'),
    ).toBe(false);
  });

  it('FR-02.4: a free-email domain never becomes a dedupe key', async () => {
    // Deduping on gmail.com would merge every Gmail user into one lead.
    await asUser(rep, () =>
      h.leads.create(
        leadInput({ emails: ['someone@gmail.com'], company: 'Gmail One' }),
      ),
    );

    const second = await asUser(rep, () =>
      h.leads.create(
        leadInput({ emails: ['different@gmail.com'], company: 'Gmail Two' }),
      ),
    );

    expect('leadId' in second).toBe(true);
    if (!('leadId' in second)) throw new Error('expected a create');
    expect(
      second.duplicates.some((entry) => entry.reason === 'company_domain'),
    ).toBe(false);
  });

  it('FR-02.4: "Create anyway" is refused for a non-manager', async () => {
    const email = 'override.test@acme-override.test';
    await asUser(rep, () =>
      h.leads.create(leadInput({ emails: [email], company: 'Override Co' })),
    );

    await expect(
      asUser(rep, () =>
        h.leads.create(
          leadInput({ emails: [email], company: 'Override Co' }),
          { createAnyway: true, canOverrideDuplicates: false },
        ),
      ),
    ).rejects.toThrow(ForbiddenError);
  });

  it('FR-02.4: a manager may Create anyway', async () => {
    const email = 'manager.override@acme-override2.test';
    await asUser(rep, () =>
      h.leads.create(leadInput({ emails: [email], company: 'Override Two' })),
    );

    const second = await asUser(manager, () =>
      h.leads.create(
        leadInput({ emails: [email], company: 'Override Two' }),
        { createAnyway: true, canOverrideDuplicates: true },
      ),
    );

    expect('leadId' in second).toBe(true);
  });

  // --- FR-02.6 status lifecycle ------------------------------------------

  it('FR-02.6: a new lead starts as New', async () => {
    const result = await asUser(rep, () =>
      h.leads.create(leadInput({ company: 'Status Start' })),
    );
    if (!('leadId' in result)) throw new Error('blocked');

    const row = await asSuperuser((client) =>
      client
        .query(`SELECT status FROM lead WHERE id = $1`, [result.leadId])
        .then((r) => r.rows[0]),
    );
    expect(row.status).toBe('new');
  });

  it('FR-02.6: New → Converted is blocked', async () => {
    const lead = await createLead('Illegal Jump');
    await expect(
      asUser(rep, () => h.leads.changeStatus(lead, 'converted')),
    ).rejects.toThrow(IllegalTransitionError);
  });

  it('FR-02.6: Unqualified requires a reason, and the database agrees', async () => {
    const lead = await createLead('Unqualified Co');

    await expect(
      asUser(rep, () => h.leads.changeStatus(lead, 'unqualified')),
    ).rejects.toThrow(ValidationError);

    const reason = await asSuperuser((client) =>
      client
        .query(
          `SELECT pv.id FROM picklist_value pv
             JOIN picklist p ON p.id = pv.picklist_id
            WHERE p.key = 'unqualified_reason' AND pv.value = 'no_budget'`,
        )
        .then((r) => r.rows[0].id),
    );

    await asUser(rep, () =>
      h.leads.changeStatus(lead, 'unqualified', { unqualifiedReasonId: reason }),
    );

    const row = await asSuperuser((client) =>
      client
        .query(`SELECT status, unqualified_reason_id FROM lead WHERE id = $1`, [lead])
        .then((r) => r.rows[0]),
    );
    expect(row.status).toBe('unqualified');
    expect(row.unqualified_reason_id).toBe(reason);
  });

  it('FR-02.6: Nurture requires a revisit date and stores it', async () => {
    const lead = await createLead('Nurture Co');

    await expect(
      asUser(rep, () => h.leads.changeStatus(lead, 'nurture')),
    ).rejects.toThrow(ValidationError);

    await asUser(rep, () =>
      h.leads.changeStatus(lead, 'nurture', { nurtureUntil: '2026-12-01' }),
    );

    const row = await asSuperuser((client) =>
      client
        .query(
          `SELECT status, to_char(nurture_until,'YYYY-MM-DD') AS until
             FROM lead WHERE id = $1`,
          [lead],
        )
        .then((r) => r.rows[0]),
    );
    expect(row.status).toBe('nurture');
    expect(row.until).toBe('2026-12-01');
  });

  it('FR-02.6: a status change is audited with before and after', async () => {
    const lead = await createLead('Audited Status');
    await asUser(rep, () => h.leads.changeStatus(lead, 'contacted'));

    const rows = await asSuperuser((client) =>
      client.query(
        `SELECT before, after FROM audit_event
          WHERE object_type = 'lead' AND object_id = $1
            AND before->>'status' IS NOT NULL`,
        [lead],
      ),
    );

    expect(rows.rowCount).toBe(1);
    expect(rows.rows[0].before.status).toBe('new');
    expect(rows.rows[0].after.status).toBe('contacted');
  });

  it('FR-02.6: a status change publishes LeadStatusChanged', async () => {
    const lead = await createLead('Evented Status');
    await asUser(rep, () => h.leads.changeStatus(lead, 'contacted'));

    const rows = await asSuperuser((client) =>
      client.query(
        `SELECT payload FROM outbox
          WHERE aggregate_id = $1 AND event_type = 'lead.LeadStatusChanged'`,
        [lead],
      ),
    );

    expect(rows.rowCount).toBe(1);
    expect(rows.rows[0].payload.to).toBe('contacted');
  });

  // --- FR-02.12 qualification --------------------------------------------

  it('FR-02.12: Qualified is blocked until all four BANT fields are set', async () => {
    const lead = await createLead('BANT Co');
    await asUser(rep, () => h.leads.changeStatus(lead, 'contacted'));

    await expect(
      asUser(rep, () => h.leads.changeStatus(lead, 'qualified')),
    ).rejects.toThrow(ValidationError);

    await asUser(rep, () =>
      h.leads.updateQualification(lead, {
        budget: '₹20 lakh',
        authority: 'VP Engineering',
        need: 'Replacing greytHR',
        timeline: 'Q3 FY27',
      }),
    );

    await expect(
      asUser(rep, () => h.leads.changeStatus(lead, 'qualified')),
    ).resolves.toBeTruthy();
  });

  it('FR-02.12: partial BANT is still blocked', async () => {
    const lead = await createLead('Partial BANT');
    await asUser(rep, () => h.leads.changeStatus(lead, 'contacted'));
    await asUser(rep, () =>
      h.leads.updateQualification(lead, { budget: '₹5 lakh', authority: 'CTO' }),
    );

    await expect(
      asUser(rep, () => h.leads.changeStatus(lead, 'qualified')),
    ).rejects.toThrow(ValidationError);
  });

  // --- FR-02.5 merge ------------------------------------------------------

  it('FR-02.5: merging moves emails, phones and tags to the survivor', async () => {
    const survivor = await createLead('Survivor Ltd', {
      emails: ['survivor@merge.test'],
    });
    const losing = await createLead('Losing Ltd', {
      emails: ['losing@merge.test'],
      phones: ['+91 98765 22222'],
    });

    const result = await asUser(manager, () =>
      h.merges.merge({ survivorId: survivor, losingId: losing }),
    );

    expect(result.emailsMoved).toBe(1);
    expect(result.phonesMoved).toBe(1);

    const emails = await asSuperuser((client) =>
      client.query(`SELECT email FROM lead_email WHERE lead_id = $1 ORDER BY email`, [
        survivor,
      ]),
    );
    expect(emails.rows.map((row) => row.email).sort()).toEqual([
      'losing@merge.test',
      'survivor@merge.test',
    ]);
  });

  it('FR-02.5: the losing id redirects to the survivor', async () => {
    const survivor = await createLead('Redirect Survivor');
    const losing = await createLead('Redirect Losing');

    await asUser(manager, () =>
      h.merges.merge({ survivorId: survivor, losingId: losing }),
    );

    expect(await asUser(manager, () => h.merges.resolveId(losing))).toBe(survivor);
    // The survivor resolves to itself.
    expect(await asUser(manager, () => h.merges.resolveId(survivor))).toBe(survivor);
  });

  it('FR-02.5: field-by-field survivorship takes only the chosen fields', async () => {
    const survivor = await createLead('Keep This Name', {
      emails: ['keep@surv.test'],
    });
    const losing = await createLead('Discard This Name', {
      emails: ['discard@surv.test'],
    });

    await asSuperuser((client) =>
      client.query(`UPDATE lead SET competitor = 'Keka' WHERE id = $1`, [losing]),
    );

    await asUser(manager, () =>
      h.merges.merge({
        survivorId: survivor,
        losingId: losing,
        // Take the competitor, keep the survivor's company name.
        fieldChoices: { competitor: 'losing' },
      }),
    );

    const row = await asSuperuser((client) =>
      client
        .query(`SELECT company, competitor FROM lead WHERE id = $1`, [survivor])
        .then((r) => r.rows[0]),
    );

    expect(row.company).toBe('Keep This Name');
    expect(row.competitor).toBe('Keka');
  });

  it('FR-02.5: an unnamed field keeps the survivor value', async () => {
    const survivor = await createLead('Default Survivor');
    const losing = await createLead('Default Losing');

    await asUser(manager, () =>
      h.merges.merge({ survivorId: survivor, losingId: losing }),
    );

    const row = await asSuperuser((client) =>
      client
        .query(`SELECT company FROM lead WHERE id = $1`, [survivor])
        .then((r) => r.rows[0]),
    );
    expect(row.company).toBe('Default Survivor');
  });

  it('FR-02.5: a lead cannot be merged into itself', async () => {
    const lead = await createLead('Self Merge');
    await expect(
      asUser(manager, () => h.merges.merge({ survivorId: lead, losingId: lead })),
    ).rejects.toThrow(ValidationError);
  });

  it('FR-02.5: a merged-away lead cannot be merged again', async () => {
    const survivor = await createLead('Twice Survivor');
    const losing = await createLead('Twice Losing');
    const third = await createLead('Twice Third');

    await asUser(manager, () =>
      h.merges.merge({ survivorId: survivor, losingId: losing }),
    );

    await expect(
      asUser(manager, () => h.merges.merge({ survivorId: third, losingId: losing })),
    ).rejects.toThrow();
  });

  it('FR-02.5: a merge is audited against BOTH ids', async () => {
    const survivor = await createLead('Audit Survivor');
    const losing = await createLead('Audit Losing');

    await asUser(manager, () =>
      h.merges.merge({ survivorId: survivor, losingId: losing }),
    );

    // Searching for the losing id must find what happened to it, not nothing.
    const rows = await asSuperuser((client) =>
      client.query(
        `SELECT object_id, after FROM audit_event
          WHERE action = 'merge' AND object_id IN ($1, $2)`,
        [survivor, losing],
      ),
    );
    expect(rows.rowCount).toBe(2);
  });

  it('FR-02.5: a merged-away lead disappears from lists', async () => {
    const survivor = await createLead('Visible Survivor');
    const losing = await createLead('Invisible Losing');

    await asUser(manager, () =>
      h.merges.merge({ survivorId: survivor, losingId: losing }),
    );

    const principal = await principalOf(manager);
    const page = await asUser(manager, () =>
      h.lists.list(principal, { filter: 'company:like:Invisible Losing' }),
    );
    expect(page.items).toHaveLength(0);
  });

  async function createLead(
    company: string,
    overrides: Partial<Parameters<typeof leadInput>[0]> = {},
  ): Promise<string> {
    const result = await asUser(rep, () =>
      h.leads.create(
        leadInput({
          company,
          emails: [`${company.toLowerCase().replace(/\W+/g, '')}@${newId().slice(0, 8)}.test`],
          ...overrides,
        }),
        { createAnyway: true, canOverrideDuplicates: true },
      ),
    );
    if (!('leadId' in result)) throw new Error('lead was blocked as a duplicate');
    return result.leadId;
  }

  async function principalOf(userId: Uuid) {
    const principal = await asUser(userId, () =>
      h.access.loadPrincipal(userId, newId()),
    );
    if (!principal) throw new Error('no principal');
    return principal;
  }
});

export { SOURCE, TERRITORY };
