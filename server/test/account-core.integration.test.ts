import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FieldError } from '../src/shared-kernel/errors/problem.js';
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
  accountInput,
  buildAccountHarness,
  TERRITORY,
  uniqueDomain,
  type AccountHarness,
} from './support/account-fixture.js';

/**
 * FR-03.1, FR-03.2, FR-03.4, FR-03.7 and FR-14.3 — accounts, contacts, sharing
 * and consent, against a real PostgreSQL.
 *
 * One test per acceptance criterion, named by FR ID so `grep -rn "FR-03.7"`
 * finds the proof.
 */
describe('account: records, hierarchy, sharing and consent', () => {
  let h: AccountHarness;
  let manager: Uuid;
  let repA: Uuid;
  let repB: Uuid;
  let teamA: Uuid;
  let teamB: Uuid;
  let managerPrincipal: SecurityPrincipal;
  let repAPrincipal: SecurityPrincipal;
  let repBPrincipal: SecurityPrincipal;

  /**
   * The field errors a call produced.
   *
   * A `ValidationError`'s message is deliberately generic — the detail the form
   * needs lives in `fieldErrors` — so asserting on the message would only ever
   * prove that validation ran, not that it named the right field.
   */
  const fieldErrorsOf = async (
    call: () => Promise<unknown>,
  ): Promise<readonly FieldError[]> => {
    try {
      await call();
    } catch (error) {
      return (error as { fieldErrors?: readonly FieldError[] }).fieldErrors ?? [];
    }
    throw new Error('expected the call to fail');
  };

  const principalFor = async (userId: Uuid): Promise<SecurityPrincipal> => {
    const principal = await asUser(userId, () =>
      h.access.loadPrincipal(userId, newId()),
    );
    if (!principal) throw new Error('no principal');
    return principal;
  };

  beforeAll(async () => {
    h = buildAccountHarness();

    teamA = await seedTeam(`account-team-a-${newId().slice(-8)}`);
    teamB = await seedTeam(`account-team-b-${newId().slice(-8)}`);
    manager = await seedUser({
      email: `acct.manager.${newId().slice(-8)}@medro.test`,
      roleId: ROLE.salesManager,
    });
    repA = await seedUser({
      email: `acct.rep.a.${newId().slice(-8)}@medro.test`,
      roleId: ROLE.salesRep,
      teamId: teamA,
    });
    repB = await seedUser({
      email: `acct.rep.b.${newId().slice(-8)}@medro.test`,
      roleId: ROLE.salesRep,
      teamId: teamB,
    });

    managerPrincipal = await principalFor(manager);
    repAPrincipal = await principalFor(repA);
    repBPrincipal = await principalFor(repB);
  }, 120_000);

  afterAll(async () => {
    await h.close();
  });

  // --- FR-03.1 account record ----------------------------------------------

  it('FR-03.1: creates an account with domains, type and territory', async () => {
    const domain = uniqueDomain();
    const created = await asUser(manager, () =>
      h.accounts.create(
        managerPrincipal,
        accountInput({ name: 'Northwind Textiles', domains: [domain] }),
      ),
    );

    expect(created.accountId).toBeDefined();

    const account = await asUser(manager, () =>
      h.accounts.get(managerPrincipal, created.accountId!),
    );
    expect(account.name).toBe('Northwind Textiles');
    expect(account.type).toBe('prospect');
    expect(account.territoryId).toBe(TERRITORY.india);

    const domains = await asUser(manager, () =>
      h.accounts.domainsOf(created.accountId!),
    );
    expect(domains).toContain(domain);
  });

  it('FR-03.1: a domain collision returns a merge suggestion, not a second account', async () => {
    const domain = uniqueDomain('shared');
    const first = await asUser(manager, () =>
      h.accounts.create(managerPrincipal, accountInput({ domains: [domain] })),
    );

    const second = await asUser(manager, () =>
      h.accounts.create(
        managerPrincipal,
        accountInput({ name: 'Acme Subsidiary', domains: [domain] }),
      ),
    );

    expect(second.accountId).toBeUndefined();
    expect(second.conflicts).toHaveLength(1);
    expect(second.conflicts?.[0]?.accountId).toBe(first.accountId);
    expect(second.conflicts?.[0]?.domain).toBe(domain);
  });

  it('FR-03.1: proceeding past the suggestion creates the account WITHOUT stealing the domain', async () => {
    const domain = uniqueDomain('subsidiary');
    const first = await asUser(manager, () =>
      h.accounts.create(managerPrincipal, accountInput({ domains: [domain] })),
    );

    const second = await asUser(manager, () =>
      h.accounts.create(
        managerPrincipal,
        accountInput({
          name: 'Acme Holdings',
          domains: [domain],
          ignoreDomainConflict: true,
        }),
      ),
    );

    expect(second.accountId).toBeDefined();

    // The domain still resolves to the first account: a conversion arriving
    // from that domain must not start landing somewhere else (FR-02.13).
    const owner = await asUser(manager, () => h.accounts.findByDomain(domain));
    expect(owner?.id).toBe(first.accountId);
  });

  it('FR-03.1: the domain is normalised, so www. and case are the same company', async () => {
    const domain = uniqueDomain('normalise');
    await asUser(manager, () =>
      h.accounts.create(managerPrincipal, accountInput({ domains: [domain] })),
    );

    const clash = await asUser(manager, () =>
      h.accounts.create(
        managerPrincipal,
        accountInput({ domains: [`WWW.${domain.toUpperCase()}`] }),
      ),
    );

    expect(clash.conflicts).toHaveLength(1);
  });

  it('FR-03.1: parent/child hierarchy rolls up the children', async () => {
    const parent = await asUser(manager, () =>
      h.accounts.create(managerPrincipal, accountInput({ name: 'Globex Group' })),
    );
    const child = await asUser(manager, () =>
      h.accounts.create(
        managerPrincipal,
        accountInput({ name: 'Globex India', parentAccountId: parent.accountId }),
      ),
    );

    const { children } = await asUser(manager, () =>
      h.accounts.children(managerPrincipal, parent.accountId!),
    );

    expect(children.map((c) => c.id)).toContain(child.accountId);
  });

  it('FR-03.1: a cyclic hierarchy is refused', async () => {
    const a = await asUser(manager, () =>
      h.accounts.create(managerPrincipal, accountInput({ name: 'Cycle A' })),
    );
    const b = await asUser(manager, () =>
      h.accounts.create(
        managerPrincipal,
        accountInput({ name: 'Cycle B', parentAccountId: a.accountId }),
      ),
    );

    const errors = await fieldErrorsOf(() =>
      asUser(manager, () =>
        h.accounts.update(managerPrincipal, a.accountId!, {
          parentAccountId: b.accountId,
        }),
      ),
    );

    expect(errors).toContainEqual(
      expect.objectContaining({
        field: 'parentAccountId',
        code: 'cyclic_hierarchy',
      }),
    );
  });

  it('FR-03.1: deleting a parent with children is refused', async () => {
    const parent = await asUser(manager, () =>
      h.accounts.create(managerPrincipal, accountInput({ name: 'Parent Co' })),
    );
    await asUser(manager, () =>
      h.accounts.create(
        managerPrincipal,
        accountInput({ name: 'Child Co', parentAccountId: parent.accountId }),
      ),
    );

    await expect(
      asUser(manager, () =>
        h.accounts.softDelete(managerPrincipal, parent.accountId!),
      ),
    ).rejects.toThrow(/child accounts/i);
  });

  // --- FR-03.4 ownership, territory and team access ------------------------

  it('FR-03.4: a territory change is stamped, so future leads can follow it', async () => {
    const created = await asUser(manager, () =>
      h.accounts.create(
        managerPrincipal,
        accountInput({ territoryId: TERRITORY.india }),
      ),
    );

    const result = await asUser(manager, () =>
      h.accounts.update(managerPrincipal, created.accountId!, {
        territoryId: TERRITORY.uae,
      }),
    );

    expect(result.territoryChanged).toBe(true);

    const stamped = await asSuperuser((client) =>
      client.query<{ territory_id: string; territory_changed_at: Date | null }>(
        `SELECT territory_id, territory_changed_at FROM account WHERE id = $1`,
        [created.accountId],
      ),
    );
    expect(stamped.rows[0]?.territory_id).toBe(TERRITORY.uae);
    expect(stamped.rows[0]?.territory_changed_at).not.toBeNull();
  });

  it('FR-03.4: a rep cannot read another team\'s account', async () => {
    const owned = await asUser(repB, () =>
      h.accounts.create(repBPrincipal, accountInput({ name: 'Rep B Co' })),
    );

    await expect(
      asUser(repA, () => h.accounts.get(repAPrincipal, owned.accountId!)),
    ).rejects.toThrow(/another user/i);
  });

  it('FR-03.4: sharing an account makes it visible without widening the role', async () => {
    const owned = await asUser(repB, () =>
      h.accounts.create(repBPrincipal, accountInput({ name: 'Shared Co' })),
    );

    await asUser(manager, () =>
      h.accounts.share(managerPrincipal, owned.accountId!, {
        teamId: teamA,
        access: 'read',
      }),
    );

    const seen = await asUser(repA, () =>
      h.accounts.get(repAPrincipal, owned.accountId!),
    );
    expect(seen.id).toBe(owned.accountId);

    // The share is visibility, not authority: Rep A still holds account.write
    // at `own` scope and this is not their record.
    await expect(
      asUser(repA, () =>
        h.accounts.update(repAPrincipal, owned.accountId!, { name: 'Hijacked' }),
      ),
    ).rejects.toThrow(/another user/i);
  });

  it('FR-03.4: a shared account appears in the list query, not only by id', async () => {
    const owned = await asUser(repB, () =>
      h.accounts.create(repBPrincipal, accountInput({ name: 'Listed Shared Co' })),
    );
    await asUser(manager, () =>
      h.accounts.share(managerPrincipal, owned.accountId!, {
        userId: repA,
        access: 'read',
      }),
    );

    const page = await asUser(repA, () =>
      h.accounts.list(repAPrincipal, { limit: 200 }),
    );
    expect(page.items.map((item) => item.id)).toContain(owned.accountId);
  });

  // --- FR-03.2 contacts ----------------------------------------------------

  it('FR-03.2: a contact requires an account', async () => {
    const errors = await fieldErrorsOf(() =>
      asUser(manager, () =>
        h.contacts.create(managerPrincipal, { firstName: 'Priya' }),
      ),
    );

    expect(errors).toContainEqual(
      expect.objectContaining({ field: 'accountId', code: 'account_required' }),
    );
  });

  it('FR-03.2: an account may be created inline with the contact', async () => {
    const domain = uniqueDomain('inline');
    const created = await asUser(manager, () =>
      h.contacts.create(managerPrincipal, {
        firstName: 'Priya',
        lastName: 'Nair',
        account: { name: 'Inline Co', domain },
        emails: [`priya.${newId().slice(-8)}@${domain}`],
      }),
    );

    expect(created.accountId).toBeDefined();
    const account = await asUser(manager, () => h.accounts.findByDomain(domain));
    expect(account?.id).toBe(created.accountId);
  });

  it('FR-03.2: a phone is stored in E.164, however it was typed', async () => {
    const account = await asUser(manager, () =>
      h.accounts.create(managerPrincipal, accountInput()),
    );

    const created = await asUser(manager, () =>
      h.contacts.create(managerPrincipal, {
        firstName: 'Ravi',
        accountId: account.accountId,
        phones: ['098765 43210'],
      }),
    );

    const stored = await asSuperuser((client) =>
      client.query<{ e164: string }>(
        `SELECT e164 FROM contact_phone WHERE contact_id = $1`,
        [created.contactId],
      ),
    );
    expect(stored.rows[0]?.e164).toBe('+919876543210');
  });

  it('FR-03.2: an email already on another contact is refused, naming it', async () => {
    const account = await asUser(manager, () =>
      h.accounts.create(managerPrincipal, accountInput()),
    );
    const email = `dup.${newId().slice(-10)}@example.test`;

    await asUser(manager, () =>
      h.contacts.create(managerPrincipal, {
        firstName: 'First',
        accountId: account.accountId,
        emails: [email],
      }),
    );

    await expect(
      asUser(manager, () =>
        h.contacts.create(managerPrincipal, {
          firstName: 'Second',
          accountId: account.accountId,
          emails: [email],
        }),
      ),
    ).rejects.toThrow(new RegExp(email, 'i'));
  });

  it('FR-03.2: an unparseable phone is refused rather than stored raw', async () => {
    const account = await asUser(manager, () =>
      h.accounts.create(managerPrincipal, accountInput()),
    );

    const errors = await fieldErrorsOf(() =>
      asUser(manager, () =>
        h.contacts.create(managerPrincipal, {
          firstName: 'Bad Number',
          accountId: account.accountId,
          phones: ['not a phone'],
        }),
      ),
    );

    expect(errors).toContainEqual(
      expect.objectContaining({ field: 'phones', code: 'unparseable_phone' }),
    );
  });

  // --- FR-03.7 consent, FR-14.3 the report ---------------------------------

  it('FR-03.7: outreach is refused when no lawful basis is recorded', async () => {
    const account = await asUser(manager, () =>
      h.accounts.create(managerPrincipal, accountInput()),
    );
    const contact = await asUser(manager, () =>
      h.contacts.create(managerPrincipal, {
        firstName: 'No Consent',
        accountId: account.accountId,
      }),
    );

    await expect(
      asUser(manager, () =>
        h.contacts.assertContactable(contact.contactId, 'email'),
      ),
    ).rejects.toThrow(/no lawful basis/i);
  });

  it('FR-03.7: recording consent with a basis makes the contact reachable', async () => {
    const account = await asUser(manager, () =>
      h.accounts.create(managerPrincipal, accountInput()),
    );
    const contact = await asUser(manager, () =>
      h.contacts.create(managerPrincipal, {
        firstName: 'Consented',
        accountId: account.accountId,
      }),
    );

    await asUser(manager, () =>
      h.contacts.recordConsent(managerPrincipal, contact.contactId, {
        channel: 'email',
        granted: true,
        basis: 'consent',
        source: 'web_form',
      }),
    );

    await expect(
      asUser(manager, () =>
        h.contacts.assertContactable(contact.contactId, 'email'),
      ),
    ).resolves.toBeUndefined();
  });

  it('FR-03.7: an unsubscribed contact is refused with the reason', async () => {
    const account = await asUser(manager, () =>
      h.accounts.create(managerPrincipal, accountInput()),
    );
    const contact = await asUser(manager, () =>
      h.contacts.create(managerPrincipal, {
        firstName: 'Opted Out',
        accountId: account.accountId,
      }),
    );

    await asUser(manager, () =>
      h.contacts.recordConsent(managerPrincipal, contact.contactId, {
        channel: 'email',
        granted: true,
        basis: 'consent',
        source: 'web_form',
      }),
    );
    await asUser(manager, () =>
      h.contacts.recordConsent(managerPrincipal, contact.contactId, {
        channel: 'email',
        granted: false,
        basis: 'consent',
        source: 'unsubscribe_link',
      }),
    );

    await expect(
      asUser(manager, () =>
        h.contacts.assertContactable(contact.contactId, 'email'),
      ),
    ).rejects.toThrow(/unsubscribed/i);

    const row = await asSuperuser((client) =>
      client.query<{ unsubscribed_at: Date | null; consent_email: boolean }>(
        `SELECT unsubscribed_at, consent_email FROM contact WHERE id = $1`,
        [contact.contactId],
      ),
    );
    expect(row.rows[0]?.unsubscribed_at).not.toBeNull();
    expect(row.rows[0]?.consent_email).toBe(false);
  });

  it('FR-03.7: withdrawing email consent does not block a phone call', async () => {
    const account = await asUser(manager, () =>
      h.accounts.create(managerPrincipal, accountInput()),
    );
    const contact = await asUser(manager, () =>
      h.contacts.create(managerPrincipal, {
        firstName: 'Call Me',
        accountId: account.accountId,
      }),
    );

    await asUser(manager, () =>
      h.contacts.recordConsent(managerPrincipal, contact.contactId, {
        channel: 'call',
        granted: true,
        basis: 'legitimate_interest',
        source: 'admin',
      }),
    );
    await asUser(manager, () =>
      h.contacts.recordConsent(managerPrincipal, contact.contactId, {
        channel: 'email',
        granted: false,
        basis: 'consent',
        source: 'unsubscribe_link',
      }),
    );

    await expect(
      asUser(manager, () =>
        h.contacts.assertContactable(contact.contactId, 'call'),
      ),
    ).resolves.toBeUndefined();
  });

  it('FR-03.7: consent is recorded once per channel, with the latest basis', async () => {
    const account = await asUser(manager, () =>
      h.accounts.create(managerPrincipal, accountInput()),
    );
    const contact = await asUser(manager, () =>
      h.contacts.create(managerPrincipal, {
        firstName: 'Rebased',
        accountId: account.accountId,
      }),
    );

    await asUser(manager, () =>
      h.contacts.recordConsent(managerPrincipal, contact.contactId, {
        channel: 'email',
        granted: true,
        basis: 'legitimate_interest',
        source: 'import',
      }),
    );
    await asUser(manager, () =>
      h.contacts.recordConsent(managerPrincipal, contact.contactId, {
        channel: 'email',
        granted: true,
        basis: 'consent',
        source: 'web_form',
      }),
    );

    const rows = await asSuperuser((client) =>
      client.query<{ basis: string; count: string }>(
        `SELECT basis, count(*) OVER ()::text AS count
           FROM contact_consent WHERE contact_id = $1 AND channel = 'email'`,
        [contact.contactId],
      ),
    );
    expect(rows.rows).toHaveLength(1);
    expect(rows.rows[0]?.basis).toBe('consent');
  });

  it('FR-14.1: a consent change is audited with the channel and basis', async () => {
    const account = await asUser(manager, () =>
      h.accounts.create(managerPrincipal, accountInput()),
    );
    const contact = await asUser(manager, () =>
      h.contacts.create(managerPrincipal, {
        firstName: 'Audited',
        accountId: account.accountId,
      }),
    );

    await asUser(manager, () =>
      h.contacts.recordConsent(managerPrincipal, contact.contactId, {
        channel: 'whatsapp',
        granted: true,
        basis: 'consent',
        source: 'web_form',
      }),
    );

    const audit = await asSuperuser((client) =>
      client.query<{ action: string; after: Record<string, unknown> }>(
        `SELECT action, after FROM audit_event
          WHERE object_type = 'contact' AND object_id = $1 AND action = 'update'
          ORDER BY at DESC LIMIT 1`,
        [contact.contactId],
      ),
    );
    expect(audit.rows[0]?.after).toMatchObject({
      channel: 'whatsapp',
      granted: true,
      basis: 'consent',
    });
  });

  it('FR-14.3: the consent report lists every channel with its lawful basis', async () => {
    const account = await asUser(manager, () =>
      h.accounts.create(managerPrincipal, accountInput()),
    );
    const contact = await asUser(manager, () =>
      h.contacts.create(managerPrincipal, {
        firstName: 'Reported',
        accountId: account.accountId,
      }),
    );

    await asUser(manager, () =>
      h.contacts.recordConsent(managerPrincipal, contact.contactId, {
        channel: 'email',
        granted: true,
        basis: 'consent',
        source: 'web_form',
      }),
    );

    const report = await asUser(manager, () =>
      h.contacts.consentReport(managerPrincipal, 'email'),
    );

    const row = report.find((entry) => entry.contactId === contact.contactId);
    expect(row).toMatchObject({
      channel: 'email',
      granted: true,
      basis: 'consent',
      source: 'web_form',
    });
  });
});
