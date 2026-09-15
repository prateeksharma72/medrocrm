import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DomainEventType, type DomainEventEnvelope } from '@medro/shared';
import { newId, type Uuid } from '../src/shared-kernel/ids/uuidv7.js';
import type { SecurityPrincipal } from '../src/shared-kernel/security/principal.js';
import { ValidationError } from '../src/shared-kernel/errors/problem.js';
import { PRICING } from '../src/modules/account/internal/domain/pricing.js';
import { asSuperuser, asUser, ROLE, seedUser } from './support/identity-fixture.js';
import {
  accountInput,
  buildAccountHarness,
  SEEDED_TENANT,
  type AccountHarness,
} from './support/account-fixture.js';

/**
 * FR-03.5 subscriptions and renewals, FR-03.3 the Account 360, FR-03.6
 * engagements.
 *
 * The renewal path spans two modules on purpose — `account` publishes,
 * `pipeline` creates — so the tests drive both halves: the sweep that publishes
 * `SubscriptionRenewalDue`, and the consumer that turns it into a deal.
 */
describe('account: subscriptions, renewals and the 360 view', () => {
  let h: AccountHarness;
  let manager: Uuid;
  let principal: SecurityPrincipal;

  const envelope = (
    type: string,
    payload: Record<string, unknown>,
  ): DomainEventEnvelope => ({
    id: newId(),
    type,
    occurredAt: new Date().toISOString(),
    tenantId: SEEDED_TENANT,
    aggregateType: 'subscription',
    aggregateId: newId(),
    actorId: null,
    correlationId: newId(),
    causationId: null,
    payload,
  });

  beforeAll(async () => {
    h = buildAccountHarness();
    manager = await seedUser({
      email: `sub.manager.${newId().slice(-8)}@medro.test`,
      roleId: ROLE.salesManager,
    });
    const loaded = await asUser(manager, () =>
      h.access.loadPrincipal(manager, newId()),
    );
    if (!loaded) throw new Error('no principal');
    principal = loaded;
  }, 120_000);

  afterAll(async () => {
    await h.close();
  });

  const newAccount = async (name = 'Subscriber Co'): Promise<Uuid> => {
    const created = await asUser(manager, () =>
      h.accounts.create(principal, accountInput({ name })),
    );
    return created.accountId!;
  };

  // --- FR-03.5 MRR ---------------------------------------------------------

  it('FR-03.5: MRR is employees × the standard rate', async () => {
    const accountId = await newAccount();
    const created = await asUser(manager, () =>
      h.subscriptions.create(principal, {
        accountId,
        plan: 'growth',
        employeeCount: 100,
        startDate: '2026-01-01',
      }),
    );

    expect(created.mrr).toBe(100 * PRICING.BASE_RATE);
    expect(created.basis).toBe('standard');
  });

  it('FR-03.5: a small headcount is floored at the minimum', async () => {
    const accountId = await newAccount('Tiny Co');
    const created = await asUser(manager, () =>
      h.subscriptions.create(principal, {
        accountId,
        plan: 'starter',
        employeeCount: 10,
        startDate: '2026-01-01',
      }),
    );

    // 10 × 199 = 1,990, which is below the floor.
    expect(created.mrr).toBe(PRICING.MINIMUM_MRR);
    expect(created.basis).toBe('minimum');
  });

  it('FR-03.5: at 150 employees the volume break applies', async () => {
    const accountId = await newAccount('Volume Co');
    const created = await asUser(manager, () =>
      h.subscriptions.create(principal, {
        accountId,
        plan: 'growth',
        employeeCount: PRICING.VOLUME_BREAK_AT,
        startDate: '2026-01-01',
      }),
    );

    expect(created.basis).toBe('volume_break');
    expect(created.mrr).toBe(PRICING.VOLUME_BREAK_AT * PRICING.VOLUME_BREAK_RATE);
  });

  it('FR-03.5: a founding partner pays the flat rate, whatever the headcount', async () => {
    const accountId = await newAccount('Founding Co');
    const created = await asUser(manager, () =>
      h.subscriptions.create(principal, {
        accountId,
        plan: 'growth',
        employeeCount: 500,
        foundingPartner: true,
        startDate: '2026-01-01',
      }),
    );

    expect(created.mrr).toBe(PRICING.FOUNDING_PARTNER_MRR);
    expect(created.basis).toBe('founding_partner');
  });

  it('FR-03.5: changing the headcount recomputes MRR', async () => {
    const accountId = await newAccount('Growing Co');
    const created = await asUser(manager, () =>
      h.subscriptions.create(principal, {
        accountId,
        plan: 'growth',
        employeeCount: 100,
        startDate: '2026-01-01',
      }),
    );

    const updated = await asUser(manager, () =>
      h.subscriptions.update(principal, created.subscriptionId, {
        employeeCount: 200,
      }),
    );

    expect(updated.mrr).toBe(200 * PRICING.VOLUME_BREAK_RATE);
  });

  it('FR-03.5: the rate that produced the MRR is stored with it', async () => {
    const accountId = await newAccount('Snapshot Co');
    const created = await asUser(manager, () =>
      h.subscriptions.create(principal, {
        accountId,
        plan: 'growth',
        employeeCount: 100,
        startDate: '2026-01-01',
      }),
    );

    const row = await asUser(manager, () =>
      h.subscriptions.byId(created.subscriptionId),
    );
    expect(Number(row?.ratePerEmployee)).toBe(PRICING.BASE_RATE);
  });

  it('FR-03.5: a live subscription makes the account a customer', async () => {
    const accountId = await newAccount('Upgraded Co');
    await asUser(manager, () =>
      h.subscriptions.create(principal, {
        accountId,
        plan: 'growth',
        employeeCount: 60,
        startDate: '2026-01-01',
      }),
    );

    const account = await asUser(manager, () => h.accounts.get(principal, accountId));
    expect(account.type).toBe('customer');
  });

  it('FR-03.5: a second live subscription on one account is refused', async () => {
    const accountId = await newAccount('Double Co');
    await asUser(manager, () =>
      h.subscriptions.create(principal, {
        accountId,
        plan: 'growth',
        employeeCount: 60,
        startDate: '2026-01-01',
      }),
    );

    await expect(
      asUser(manager, () =>
        h.subscriptions.create(principal, {
          accountId,
          plan: 'growth',
          employeeCount: 80,
          startDate: '2026-06-01',
        }),
      ),
    ).rejects.toThrow(/already has a live subscription/i);
  });

  it('FR-03.5: the renewal date defaults to one year after the start', async () => {
    const accountId = await newAccount('Default Term Co');
    const created = await asUser(manager, () =>
      h.subscriptions.create(principal, {
        accountId,
        plan: 'growth',
        employeeCount: 60,
        startDate: '2026-03-15',
      }),
    );

    const row = await asUser(manager, () =>
      h.subscriptions.byId(created.subscriptionId),
    );
    expect(row?.renewalDate).toBe('2027-03-15');
  });

  it('FR-03.5 / NFR-04: a renewal date on or before the start is a field error, not a 500', async () => {
    const accountId = await newAccount('Same Day Co');

    await expect(
      asUser(manager, () =>
        h.subscriptions.create(principal, {
          accountId,
          plan: 'growth',
          employeeCount: 60,
          startDate: '2026-03-15',
          renewalDate: '2026-03-15',
        }),
      ),
      // Without this check the database constraint answers instead, and the
      // caller gets "internal server error" for a date they typed.
    ).rejects.toThrow(ValidationError);
  });

  it('FR-03.5 / NFR-04: moving a renewal back before the start is refused the same way', async () => {
    const accountId = await newAccount('Back Date Co');
    const created = await asUser(manager, () =>
      h.subscriptions.create(principal, {
        accountId,
        plan: 'growth',
        employeeCount: 60,
        startDate: '2026-03-15',
      }),
    );

    await expect(
      asUser(manager, () => h.subscriptions.update(principal, created.subscriptionId, { renewalDate: '2026-01-01' })),
    ).rejects.toThrow(ValidationError);
  });

  // --- FR-03.5 the renewal pipeline ---------------------------------------

  it('FR-03.5: a subscription renewing inside 90 days publishes SubscriptionRenewalDue', async () => {
    const accountId = await newAccount('Renewing Co');
    const created = await asUser(manager, () =>
      h.subscriptions.create(principal, {
        accountId,
        plan: 'growth',
        employeeCount: 100,
        startDate: '2025-01-01',
        renewalDate: inDays(30),
      }),
    );

    const published = await asUser(manager, () =>
      h.db.transaction('test.sweep', (tx) => h.subscriptions.publishDueRenewals(tx)),
    );
    expect(published).toBeGreaterThan(0);

    const outbox = await asSuperuser((client) =>
      client.query<{ payload: { subscriptionId: string } }>(
        `SELECT payload FROM outbox
          WHERE event_type = $1
            AND payload->>'subscriptionId' = $2`,
        [DomainEventType.SubscriptionRenewalDue, created.subscriptionId],
      ),
    );
    expect(outbox.rowCount).toBeGreaterThan(0);
  });

  it('FR-03.5: a subscription renewing beyond 90 days is left alone', async () => {
    const accountId = await newAccount('Far Future Co');
    const created = await asUser(manager, () =>
      h.subscriptions.create(principal, {
        accountId,
        plan: 'growth',
        employeeCount: 100,
        startDate: '2025-01-01',
        renewalDate: inDays(200),
      }),
    );

    await asUser(manager, () =>
      h.db.transaction('test.sweep', (tx) => h.subscriptions.publishDueRenewals(tx)),
    );

    const outbox = await asSuperuser((client) =>
      client.query(
        `SELECT 1 FROM outbox
          WHERE event_type = $1 AND payload->>'subscriptionId' = $2`,
        [DomainEventType.SubscriptionRenewalDue, created.subscriptionId],
      ),
    );
    expect(outbox.rowCount).toBe(0);
  });

  it('FR-03.5: the event creates a renewal deal at Upcoming in the renewal pipeline', async () => {
    const accountId = await newAccount('Renewal Deal Co');
    const created = await asUser(manager, () =>
      h.subscriptions.create(principal, {
        accountId,
        plan: 'growth',
        employeeCount: 100,
        startDate: '2025-01-01',
        renewalDate: inDays(45),
      }),
    );

    await runRenewalHandler(created.subscriptionId, accountId, inDays(45));

    const deal = await asSuperuser((client) =>
      client.query<{ id: string; stage_key: string; pipeline_key: string; amount: string }>(
        `SELECT o.id, s.key AS stage_key, p.key AS pipeline_key,
                o.amount::text AS amount
           FROM opportunity o
           JOIN stage s ON s.id = o.stage_id
           JOIN pipeline p ON p.id = o.pipeline_id
          WHERE o.subscription_id = $1`,
        [created.subscriptionId],
      ),
    );

    expect(deal.rows).toHaveLength(1);
    expect(deal.rows[0]?.pipeline_key).toBe('renewal');
    expect(deal.rows[0]?.stage_key).toBe('upcoming');
    // Annualised from the monthly figure.
    expect(Number(deal.rows[0]?.amount)).toBe(100 * PRICING.BASE_RATE * 12);
  });

  it('FR-03.5: a repeated event does NOT create a second renewal deal', async () => {
    const accountId = await newAccount('Idempotent Renewal Co');
    const created = await asUser(manager, () =>
      h.subscriptions.create(principal, {
        accountId,
        plan: 'growth',
        employeeCount: 100,
        startDate: '2025-01-01',
        renewalDate: inDays(60),
      }),
    );

    // The sweep republishes every day inside the window — that is what makes a
    // worker outage recoverable — so the consumer sees the same subscription
    // many times, each event with its own id. Only the open-deal check stops
    // them becoming many deals.
    await runRenewalHandler(created.subscriptionId, accountId, inDays(60));
    await runRenewalHandler(created.subscriptionId, accountId, inDays(60));
    await runRenewalHandler(created.subscriptionId, accountId, inDays(60));

    const deals = await asSuperuser((client) =>
      client.query(`SELECT id FROM opportunity WHERE subscription_id = $1`, [
        created.subscriptionId,
      ]),
    );
    expect(deals.rowCount).toBe(1);
  });

  it('FR-03.5: a renewal with no owner anywhere is skipped rather than left unowned', async () => {
    const accountId = await asSuperuser(async (client) => {
      const id = newId();
      await client.query(
        `INSERT INTO account (id, tenant_id, name, type, created_at, updated_at)
         VALUES ($1, $2, 'Ownerless Co', 'customer', now(), now())`,
        [id, SEEDED_TENANT],
      );
      return id as Uuid;
    });

    await runRenewalHandler(newId(), accountId, inDays(30), null);

    const deals = await asSuperuser((client) =>
      client.query(`SELECT id FROM opportunity WHERE account_id = $1`, [accountId]),
    );
    expect(deals.rowCount).toBe(0);
  });

  // --- FR-03.3 the 360 view, FR-03.6 engagements ---------------------------

  it('FR-03.3: the 360 view returns contacts, subscription and opportunities together', async () => {
    const accountId = await newAccount('Three Sixty Co');

    await asUser(manager, () =>
      h.contacts.create(principal, {
        firstName: 'Meera',
        accountId,
        emails: [`meera.${newId().slice(-8)}@example.test`],
      }),
    );
    await asUser(manager, () =>
      h.subscriptions.create(principal, {
        accountId,
        plan: 'growth',
        employeeCount: 80,
        startDate: '2026-01-01',
      }),
    );
    await asUser(manager, () =>
      h.opportunities.create(principal, {
        name: 'Expansion',
        accountId,
        pipelineKey: 'services',
        businessLine: 'services',
        amount: 500_000,
      }),
    );

    const view = await asUser(manager, () => h.view.view(principal, accountId));

    expect(view.contacts).toHaveLength(1);
    expect(view.subscription).toMatchObject({ plan: 'growth' });
    expect(view.panels.opportunities?.items).toHaveLength(1);
    expect(view.panels.opportunities?.summary).toMatchObject({ open: 1 });
  });

  it('FR-03.3: each 360 tab can be loaded on its own', async () => {
    const accountId = await newAccount('Lazy Tab Co');
    await asUser(manager, () =>
      h.opportunities.create(principal, {
        name: 'Tab deal',
        accountId,
        pipelineKey: 'services',
        businessLine: 'services',
        amount: 100_000,
      }),
    );

    const panel = await asUser(manager, () =>
      h.view.panel(principal, accountId, 'opportunities'),
    );
    expect(panel.key).toBe('opportunities');
    expect(panel.items).toHaveLength(1);
  });

  it('FR-03.1: the hierarchy roll-up sums open deals across parent and children', async () => {
    const parentId = await newAccount('Roll-up Parent');
    const child = await asUser(manager, () =>
      h.accounts.create(
        principal,
        accountInput({ name: 'Roll-up Child', parentAccountId: parentId }),
      ),
    );

    await asUser(manager, () =>
      h.opportunities.create(principal, {
        name: 'Parent deal',
        accountId: parentId,
        pipelineKey: 'services',
        businessLine: 'services',
        amount: 300_000,
      }),
    );
    await asUser(manager, () =>
      h.opportunities.create(principal, {
        name: 'Child deal',
        accountId: child.accountId!,
        pipelineKey: 'services',
        businessLine: 'services',
        amount: 200_000,
      }),
    );

    const view = await asUser(manager, () => h.view.view(principal, parentId));
    expect(view.hierarchy.rolledUpOpenValue).toBe(500_000);
  });

  it('FR-03.6: an engagement is recorded against the account with its consent flag', async () => {
    const accountId = await newAccount('Engaged Co');
    await asUser(manager, () =>
      h.subscriptions.createEngagement(principal, {
        accountId,
        name: 'Data platform build',
        value: 2_500_000,
        caseStudyConsent: true,
      }),
    );

    const engagements = await asUser(manager, () =>
      h.subscriptions.engagementsFor(accountId),
    );
    expect(engagements).toHaveLength(1);
    expect(engagements[0]).toMatchObject({
      name: 'Data platform build',
      caseStudyConsent: true,
    });
  });

  /** Drives the `cg-pipeline` renewal handler the way the consumer would. */
  async function runRenewalHandler(
    subscriptionId: string,
    accountId: string,
    renewalDate: string,
    ownerId: string | null = manager,
  ): Promise<void> {
    const handler =
      h.pipelineHandlers.handlers()[DomainEventType.SubscriptionRenewalDue]!;

    await asUser(manager, () =>
      h.db.transaction('test.renewalConsumer', (tx) =>
        handler(
          envelope(DomainEventType.SubscriptionRenewalDue, {
            subscriptionId,
            accountId,
            ownerId,
            plan: 'growth',
            mrr: 100 * PRICING.BASE_RATE,
            renewalDate,
          }),
          tx,
        ),
      ),
    );
  }
});

/** A date `days` from today, as `YYYY-MM-DD`. */
function inDays(days: number): string {
  const date = new Date();
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}
