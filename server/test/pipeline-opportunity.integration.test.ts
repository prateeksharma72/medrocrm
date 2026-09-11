import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DomainEventType } from '@medro/shared';
import { newId, type Uuid } from '../src/shared-kernel/ids/uuidv7.js';
import type { SecurityPrincipal } from '../src/shared-kernel/security/principal.js';
import { asSuperuser, asUser, ROLE, seedUser } from './support/identity-fixture.js';
import {
  accountInput,
  buildAccountHarness,
  SEEDED_TENANT,
  STAGE,
  type AccountHarness,
} from './support/account-fixture.js';

/**
 * FR-04.1 to FR-04.9 — the opportunity record, gated stage moves, line items,
 * stagnation, close evidence and the handoff.
 *
 * The seeded Services pipeline is the fixture throughout: its stages carry the
 * exact `required_fields` and exit checklists the FRD specifies, so a test that
 * passes here is testing the shipped configuration rather than one invented for
 * the test.
 */
describe('pipeline: opportunities, stage gating and close', () => {
  let h: AccountHarness;
  let manager: Uuid;
  let principal: SecurityPrincipal;
  let accountId: Uuid;
  let lossReasonId: string;

  /** The exit checklist of a seeded stage, so a test never retypes it. */
  const checklistOf = async (stageId: string): Promise<string[]> => {
    const result = await asSuperuser((client) =>
      client.query<{ checklist: string[] }>(
        `SELECT checklist FROM stage WHERE id = $1`,
        [stageId],
      ),
    );
    return result.rows[0]?.checklist ?? [];
  };

  beforeAll(async () => {
    h = buildAccountHarness();
    manager = await seedUser({
      email: `deal.manager.${newId().slice(-8)}@medro.test`,
      roleId: ROLE.salesManager,
    });
    const loaded = await asUser(manager, async () =>
      h.access.loadPrincipal(manager, newId()),
    );
    if (!loaded) throw new Error('no principal');
    principal = loaded;

    const created = await asUser(manager, async () =>
      h.accounts.create(principal, accountInput({ name: 'Deal Co' })),
    );
    accountId = created.accountId!;

    const reason = await asSuperuser((client) =>
      client.query<{ id: string }>(
        `SELECT v.id FROM picklist_value v
           JOIN picklist p ON p.id = v.picklist_id
          WHERE p.key = 'loss_reason' LIMIT 1`,
      ),
    );
    lossReasonId = reason.rows[0]!.id;
  }, 120_000);

  afterAll(async () => {
    await h.close();
  });

  const newDeal = async (
    overrides: Record<string, unknown> = {},
  ): Promise<Uuid> => {
    const created = await asUser(manager, async () =>
      h.opportunities.create(principal, {
        name: 'Platform build',
        accountId,
        pipelineKey: 'services',
        businessLine: 'services',
        amount: 1_000_000,
        ...overrides,
      } as Parameters<typeof h.opportunities.create>[1]),
    );
    return created.opportunityId;
  };

  // --- FR-04.2 the record --------------------------------------------------

  it('FR-04.2: a deal is created at the first stage of its pipeline', async () => {
    const id = await newDeal();
    const deal = await asUser(manager, async () => h.opportunities.get(principal, id));

    expect(deal.stageId).toBe(STAGE.servicesDiscovery);
    // Discovery's probability from the FRD's stage table.
    expect(deal.probability).toBe(10);
    expect(deal.status).toBe('open');
  });

  it('FR-04.2: amount_base is INR at the rate that applied, snapshotted', async () => {
    const id = await newDeal({ amount: 1000, currency: 'AED' });

    const row = await asSuperuser((client) =>
      client.query<{ amount_base: string; fx_rate: string; fx_rate_date: string }>(
        `SELECT amount_base::text, fx_rate::text, fx_rate_date::text
           FROM opportunity WHERE id = $1`,
        [id],
      ),
    );

    const rate = Number(row.rows[0]!.fx_rate);
    expect(rate).toBeGreaterThan(1);
    expect(Number(row.rows[0]!.amount_base)).toBeCloseTo(1000 * rate, 2);
    expect(row.rows[0]!.fx_rate_date).not.toBeNull();
  });

  it('FR-04.2: an unknown currency is refused rather than treated as INR', async () => {
    await expect(newDeal({ amount: 100, currency: 'XYZ' })).rejects.toThrow();
  });

  it('FR-04.2: the forecast category defaults from the stage probability', async () => {
    const id = await newDeal();
    const deal = await asUser(manager, async () => h.opportunities.get(principal, id));
    // Discovery is 10%, which is pipeline rather than commit.
    expect(deal.forecastCategory).toBe('pipeline');
  });

  it('FR-04.2: an owner override of probability survives the next stage move', async () => {
    const id = await newDeal();

    await asUser(manager, async () =>
      h.opportunities.update(principal, id, { probability: 55 }),
    );

    await asUser(manager, async () =>
      h.stages.move(principal, id, {
        stageKey: 'scoping',
        checklistConfirmed: await checklistOf(
          '01900000-0009-7000-8000-000000000002',
        ),
      }),
    );

    const deal = await asUser(manager, async () => h.opportunities.get(principal, id));
    // Scoping's stage default is 25; the deliberate override is not reset.
    expect(deal.probability).toBe(55);
  });

  it('FR-04.2: a deal publishes OpportunityCreated', async () => {
    const id = await newDeal();

    const outbox = await asSuperuser((client) =>
      client.query(
        `SELECT 1 FROM outbox
          WHERE event_type = $1 AND aggregate_id = $2`,
        [DomainEventType.OpportunityCreated, id],
      ),
    );
    expect(outbox.rowCount).toBe(1);
  });

  // --- FR-04.1 the stage/pipeline invariant --------------------------------

  it('FR-04.1: a stage from another pipeline is rejected by the database trigger', async () => {
    const id = await newDeal();

    // Straight at the table as the superuser, bypassing every service check —
    // the point is that the invariant holds even when the application does not
    // enforce it, which is what a trigger buys over a service-layer rule.
    await expect(
      asSuperuser((client) =>
        client.query(
          `UPDATE opportunity SET stage_id = $2 WHERE id = $1`,
          [id, STAGE.medroworksTrial],
        ),
      ),
    ).rejects.toThrow(/belongs to pipeline/i);
  });

  it('FR-04.1: a stage key from another pipeline is refused by name too', async () => {
    const id = await newDeal();

    await expect(
      asUser(manager, async () =>
        h.stages.move(principal, id, { stageKey: 'trial_demo_booked' }),
      ),
    ).rejects.toThrow();
  });

  // --- FR-04.1 / FR-04.3 gated moves ---------------------------------------

  it('FR-04.1: a move is refused with the LIST of missing items, not the first', async () => {
    const id = await newDeal({ amount: 0 });

    const result = await asUser(manager, async () =>
      h.stages.move(principal, id, { stageKey: 'proposal_sent' }),
    );

    expect(result.moved).toBe(false);
    const keys = (result.missing ?? []).map((item) => item.key);
    // Both required fields AND both checklist items, in one response.
    expect(keys).toContain('amount');
    expect(keys).toContain('expected_close');
    expect(result.missing?.filter((item) => item.kind === 'checklist')).toHaveLength(
      2,
    );
  });

  it('FR-04.1: satisfying every requirement lets the move through', async () => {
    const id = await newDeal({ amount: 900_000, expectedClose: '2026-12-31' });

    const result = await asUser(manager, async () =>
      h.stages.move(principal, id, {
        stageKey: 'proposal_sent',
        checklistConfirmed: await checklistOf(STAGE.servicesProposal),
      }),
    );

    expect(result.moved).toBe(true);
    expect(result.stageId).toBe(STAGE.servicesProposal);

    const deal = await asUser(manager, async () => h.opportunities.get(principal, id));
    expect(deal.probability).toBe(45);
  });

  it('FR-04.3: the board can ask what a move would require before attempting it', async () => {
    const id = await newDeal({ amount: 0 });

    const { missing } = await asUser(manager, async () =>
      h.stages.requirementsFor(principal, id, 'proposal_sent'),
    );

    expect(missing.map((item) => item.key)).toContain('amount');
  });

  it('FR-04.3: every move writes a stage history row with the time spent', async () => {
    const id = await newDeal({ amount: 900_000, expectedClose: '2026-12-31' });

    await asUser(manager, async () =>
      h.stages.move(principal, id, {
        stageKey: 'proposal_sent',
        checklistConfirmed: await checklistOf(STAGE.servicesProposal),
      }),
    );

    const history = await asUser(manager, async () =>
      h.stages.historyFor(principal, id),
    );

    // The creation entry plus the move.
    expect(history).toHaveLength(2);
    expect(history[0]?.from).toBeNull();
    expect(history[1]?.to).toBe('Proposal Sent');
    expect(history[1]?.hours).not.toBeNull();
  });

  it('FR-04.3: a move publishes StageChanged', async () => {
    const id = await newDeal({ amount: 900_000, expectedClose: '2026-12-31' });

    await asUser(manager, async () =>
      h.stages.move(principal, id, {
        stageKey: 'proposal_sent',
        checklistConfirmed: await checklistOf(STAGE.servicesProposal),
      }),
    );

    const outbox = await asSuperuser((client) =>
      client.query(
        `SELECT 1 FROM outbox WHERE event_type = $1 AND aggregate_id = $2`,
        [DomainEventType.StageChanged, id],
      ),
    );
    expect(outbox.rowCount).toBe(1);
  });

  // --- FR-04.5 close gating ------------------------------------------------

  it('FR-04.5: Closed Won without a PO number or signed document is refused', async () => {
    const id = await newDeal({ amount: 900_000, expectedClose: '2026-12-31' });

    const result = await asUser(manager, async () =>
      h.stages.move(principal, id, {
        stageKey: 'closed_won',
        checklistConfirmed: await checklistOf(STAGE.servicesWon),
      }),
    );

    expect(result.moved).toBe(false);
    expect(result.missing?.map((item) => item.key)).toContain('signedDocumentId');
  });

  it('FR-04.5: Closed Won with a PO number succeeds and stamps won_at', async () => {
    const id = await newDeal({ amount: 900_000, expectedClose: '2026-12-31' });

    const result = await asUser(manager, async () =>
      h.stages.move(principal, id, {
        stageKey: 'closed_won',
        checklistConfirmed: await checklistOf(STAGE.servicesWon),
        poNumber: 'PO-2026-0042',
      }),
    );

    expect(result.moved).toBe(true);
    expect(result.status).toBe('won');

    const row = await asSuperuser((client) =>
      client.query<{ won_at: Date | null; closed_by: string }>(
        `SELECT won_at, closed_by FROM opportunity WHERE id = $1`,
        [id],
      ),
    );
    expect(row.rows[0]?.won_at).not.toBeNull();
    expect(row.rows[0]?.closed_by).toBe(manager);
  });

  it('FR-04.5: Closed Lost requires both a reason and a competitor', async () => {
    const id = await newDeal({ amount: 900_000 });

    const missingBoth = await asUser(manager, async () =>
      h.stages.move(principal, id, {
        stageKey: 'closed_lost',
        checklistConfirmed: await checklistOf(STAGE.servicesLost),
      }),
    );
    const keys = (missingBoth.missing ?? []).map((item) => item.key);
    expect(keys).toContain('lossReasonId');
    expect(keys).toContain('competitorId');

    const reasonOnly = await asUser(manager, async () =>
      h.stages.move(principal, id, {
        stageKey: 'closed_lost',
        checklistConfirmed: await checklistOf(STAGE.servicesLost),
        lossReasonId,
      }),
    );
    expect(reasonOnly.moved).toBe(false);
    expect((reasonOnly.missing ?? []).map((item) => item.key)).toContain(
      'competitorId',
    );
  });

  it('FR-04.5: Closed Lost with both succeeds and publishes OpportunityClosed', async () => {
    const id = await newDeal({ amount: 900_000 });

    const result = await asUser(manager, async () =>
      h.stages.move(principal, id, {
        stageKey: 'closed_lost',
        checklistConfirmed: await checklistOf(STAGE.servicesLost),
        lossReasonId,
        competitor: 'Darwinbox',
      }),
    );

    expect(result.moved).toBe(true);
    expect(result.status).toBe('lost');

    const outbox = await asSuperuser((client) =>
      client.query(
        `SELECT 1 FROM outbox WHERE event_type = $1 AND aggregate_id = $2`,
        [DomainEventType.OpportunityClosed, id],
      ),
    );
    expect(outbox.rowCount).toBe(1);
  });

  it('FR-04.5: the database refuses a won deal with no evidence, whatever the caller does', async () => {
    const id = await newDeal({ amount: 900_000 });

    await expect(
      asSuperuser((client) =>
        client.query(
          `UPDATE opportunity SET status = 'won' WHERE id = $1`,
          [id],
        ),
      ),
    ).rejects.toThrow(/chk_opp_won_evidence/i);
  });

  it('FR-04.5: a closed deal cannot be dragged to another stage', async () => {
    const id = await newDeal({ amount: 900_000, expectedClose: '2026-12-31' });
    await asUser(manager, async () =>
      h.stages.move(principal, id, {
        stageKey: 'closed_won',
        checklistConfirmed: await checklistOf(STAGE.servicesWon),
        poNumber: 'PO-1',
      }),
    );

    await expect(
      asUser(manager, async () =>
        h.stages.move(principal, id, { stageKey: 'negotiation' }),
      ),
    ).rejects.toThrow(/closed/i);
  });

  // --- FR-04.8 line items --------------------------------------------------

  it('FR-04.8: adding a line item derives the amount and locks manual editing', async () => {
    const id = await newDeal({ amount: 100 });

    const added = await asUser(manager, async () =>
      h.lineItems.add(principal, id, {
        description: 'Data platform build',
        quantity: 10,
        unitRate: 50_000,
      }),
    );

    expect(Number(added.amount)).toBe(500_000);

    await expect(
      asUser(manager, async () =>
        h.opportunities.update(principal, id, { amount: 999 }),
      ),
    ).rejects.toThrow();
  });

  it('FR-04.8: a line discount is applied to the derived amount', async () => {
    const id = await newDeal({ amount: 0 });

    const added = await asUser(manager, async () =>
      h.lineItems.add(principal, id, {
        description: 'Discounted retainer',
        quantity: 2,
        unitRate: 100_000,
        discountPct: 10,
      }),
    );

    expect(Number(added.amount)).toBe(180_000);
  });

  it('FR-04.8: removing the last line item unlocks the amount again', async () => {
    const id = await newDeal({ amount: 0 });
    const added = await asUser(manager, async () =>
      h.lineItems.add(principal, id, {
        description: 'One-off',
        quantity: 1,
        unitRate: 250_000,
      }),
    );

    const removed = await asUser(manager, async () =>
      h.lineItems.remove(principal, id, added.id),
    );
    expect(removed.locked).toBe(false);

    await expect(
      asUser(manager, async () =>
        h.opportunities.update(principal, id, { amount: 300_000 }),
      ),
    ).resolves.toBeUndefined();
  });

  it('FR-04.8: the derived amount converts to INR like any other', async () => {
    const id = await newDeal({ amount: 0, currency: 'AED' });
    await asUser(manager, async () =>
      h.lineItems.add(principal, id, {
        description: 'UAE retainer',
        quantity: 1,
        unitRate: 10_000,
      }),
    );

    const row = await asSuperuser((client) =>
      client.query<{ amount_base: string; fx_rate: string }>(
        `SELECT amount_base::text, fx_rate::text FROM opportunity WHERE id = $1`,
        [id],
      ),
    );
    expect(Number(row.rows[0]!.amount_base)).toBeCloseTo(
      10_000 * Number(row.rows[0]!.fx_rate),
      2,
    );
  });

  // --- FR-04.4 stagnation --------------------------------------------------

  it('FR-04.4: a deal silent past its stage threshold appears in Stale Deals', async () => {
    const id = await newDeal({ amount: 500_000 });

    // Services stages rot at 14 days (Appendix B).
    await asSuperuser((client) =>
      client.query(
        `UPDATE opportunity
            SET stage_entered_at = now() - interval '20 days',
                last_activity_at = now() - interval '20 days'
          WHERE id = $1`,
        [id],
      ),
    );

    const stale = await asUser(manager, async () =>
      h.opportunities.stale(principal, 'services'),
    );
    const row = stale.find((deal) => deal.id === id);
    expect(row).toBeDefined();
    expect(row?.threshold).toBe(14);
    expect(row?.daysSilent).toBeGreaterThanOrEqual(20);
  });

  it('FR-04.4: an ActivityLogged event clears the stale flag', async () => {
    const id = await newDeal({ amount: 500_000 });
    await asSuperuser((client) =>
      client.query(
        `UPDATE opportunity
            SET stage_entered_at = now() - interval '20 days',
                last_activity_at = now() - interval '20 days'
          WHERE id = $1`,
        [id],
      ),
    );

    const handler = h.pipelineHandlers.handlers()[DomainEventType.ActivityLogged]!;
    await asUser(manager, async () =>
      h.db.transaction('test.activity', (tx) =>
        handler(
          {
            id: newId(),
            type: DomainEventType.ActivityLogged,
            occurredAt: new Date().toISOString(),
            tenantId: SEEDED_TENANT,
            aggregateType: 'activity',
            aggregateId: newId(),
            actorId: manager,
            correlationId: newId(),
            causationId: null,
            payload: { relatedType: 'opportunity', relatedId: id },
          },
          tx,
        ),
      ),
    );

    const stale = await asUser(manager, async () =>
      h.opportunities.stale(principal, 'services'),
    );
    expect(stale.find((deal) => deal.id === id)).toBeUndefined();
  });

  it('FR-04.4: a MedroWorks trial stage rots at 7 days, not 14', async () => {
    const id = (
      await asUser(manager, async () =>
        h.opportunities.create(principal, {
          name: 'Trial deal',
          accountId,
          pipelineKey: 'medroworks',
          businessLine: 'medroworks',
          amount: 100_000,
        }),
      )
    ).opportunityId;

    await asSuperuser((client) =>
      client.query(
        `UPDATE opportunity
            SET stage_entered_at = now() - interval '9 days',
                last_activity_at = now() - interval '9 days'
          WHERE id = $1`,
        [id],
      ),
    );

    const stale = await asUser(manager, async () =>
      h.opportunities.stale(principal, 'medroworks'),
    );
    expect(stale.find((deal) => deal.id === id)?.threshold).toBe(7);
  });

  // --- FR-04.9 handoff -----------------------------------------------------

  it('FR-04.9: Closed Won generates a handoff summary with commercials and contacts', async () => {
    const id = await newDeal({ amount: 0, expectedClose: '2026-12-31' });

    await asUser(manager, async () =>
      h.lineItems.add(principal, id, {
        description: 'Implementation',
        quantity: 1,
        unitRate: 800_000,
      }),
    );

    const contact = await asUser(manager, async () =>
      h.contacts.create(principal, {
        firstName: 'Anita',
        lastName: 'Rao',
        accountId,
        emails: [`anita.${newId().slice(-8)}@example.test`],
      }),
    );
    await asUser(manager, async () =>
      h.contacts.setContactRoles(principal, id, [
        { contactId: contact.contactId, role: 'economic_buyer', isPrimary: true },
      ]),
    );

    const result = await asUser(manager, async () =>
      h.stages.move(principal, id, {
        stageKey: 'closed_won',
        checklistConfirmed: await checklistOf(STAGE.servicesWon),
        poNumber: 'PO-2026-0100',
      }),
    );

    expect(result.handoff).toMatchObject({
      commercials: { currency: 'INR' },
    });
    expect(
      (result.handoff as { contacts: Array<{ name: string }> }).contacts[0]?.name,
    ).toBe('Anita Rao');

    // Stored, not rendered on demand: it is a record of what was handed over.
    const stored = await asUser(manager, async () => h.opportunities.get(principal, id));
    expect(stored.handoffSummary).not.toBeNull();
  });

  it('FR-04.9: a MedroWorks win requests the onboarding task set', async () => {
    const before = h.tasks.requested.length;

    const id = (
      await asUser(manager, async () =>
        h.opportunities.create(principal, {
          name: 'MedroWorks win',
          accountId,
          pipelineKey: 'medroworks',
          businessLine: 'medroworks',
          amount: 600_000,
        }),
      )
    ).opportunityId;

    await asUser(manager, async () =>
      h.stages.move(principal, id, {
        stageKey: 'closed_won',
        checklistConfirmed: await checklistOf(STAGE.medroworksWon),
        poNumber: 'PO-MW-1',
      }),
    );

    const requested = h.tasks.requested.slice(before);
    expect(requested).toHaveLength(3);
    expect(requested.map((task) => task.title)).toEqual([
      'Create and configure MedroWorks tenant',
      'Employee data import',
      'Admin and HR training session',
    ]);
    expect(requested.every((task) => task.relatedId === id)).toBe(true);
  });

  it('FR-04.9: a services win does NOT create onboarding tasks', async () => {
    const before = h.tasks.requested.length;
    const id = await newDeal({ amount: 500_000, expectedClose: '2026-12-31' });

    await asUser(manager, async () =>
      h.stages.move(principal, id, {
        stageKey: 'closed_won',
        checklistConfirmed: await checklistOf(STAGE.servicesWon),
        poNumber: 'PO-SVC-1',
      }),
    );

    expect(h.tasks.requested.slice(before)).toHaveLength(0);
  });
});
