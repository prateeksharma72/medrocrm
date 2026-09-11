import { afterAll, beforeAll, describe, expect, it } from 'vitest';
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
  PIPELINE,
  STAGE,
  type AccountHarness,
} from './support/account-fixture.js';

/**
 * FR-04.3 the board, FR-04.6 the weighted forecast, FR-09.5 quota attainment.
 *
 * The suite is hermetic: its deals sit in their own pipeline-sized corner of
 * the data — a dedicated owner, a dedicated account — so another file's
 * fixtures cannot move a total it asserts on. That lesson came from FR-02.7,
 * where a shared seeded rule made two suites fight over a load cap.
 */
describe('pipeline: board, forecast and quota', () => {
  let h: AccountHarness;
  let manager: Uuid;
  let rep: Uuid;
  let team: Uuid;
  let managerPrincipal: SecurityPrincipal;
  let repPrincipal: SecurityPrincipal;
  let accountId: Uuid;

  beforeAll(async () => {
    h = buildAccountHarness();

    team = await seedTeam(`forecast-team-${newId().slice(-8)}`);
    manager = await seedUser({
      email: `fc.manager.${newId().slice(-8)}@medro.test`,
      roleId: ROLE.salesManager,
    });
    rep = await seedUser({
      email: `fc.rep.${newId().slice(-8)}@medro.test`,
      roleId: ROLE.salesRep,
      teamId: team,
    });

    managerPrincipal = (await asUser(manager, () =>
      h.access.loadPrincipal(manager, newId()),
    ))!;
    repPrincipal = (await asUser(rep, () =>
      h.access.loadPrincipal(rep, newId()),
    ))!;

    const created = await asUser(manager, () =>
      h.accounts.create(managerPrincipal, accountInput({ name: 'Forecast Co' })),
    );
    accountId = created.accountId!;
  }, 120_000);

  afterAll(async () => {
    await h.close();
  });

  const dealFor = async (
    owner: Uuid,
    principal: SecurityPrincipal,
    overrides: Record<string, unknown> = {},
  ): Promise<Uuid> => {
    const created = await asUser(owner, () =>
      h.opportunities.create(principal, {
        name: 'Forecast deal',
        accountId,
        pipelineKey: 'services',
        businessLine: 'services',
        amount: 100_000,
        ownerId: owner,
        ...overrides,
      } as Parameters<typeof h.opportunities.create>[1]),
    );
    return created.opportunityId;
  };

  // --- FR-04.3 the board ---------------------------------------------------

  it('FR-04.3: the board returns every stage of the pipeline, empty ones included', async () => {
    const board = await asUser(manager, () =>
      h.boards.board(managerPrincipal, 'services'),
    );

    expect(board.pipeline.key).toBe('services');

    // The seven seeded stages, in the FRD's order, including the ones no deal
    // is sitting in — a board that hid an empty column would leave a user with
    // nowhere to drag a card to.
    //
    // A subset check, not an exact list: `pipeline.configure` lets an admin add
    // a stage, and the admin suite does exactly that. Asserting the total count
    // would be asserting that no other test file has run, which is a statement
    // about the scheduler rather than about the board.
    const keys = board.columns.map((column) => column.key);
    expect(keys).toEqual(
      expect.arrayContaining([
        'discovery',
        'scoping',
        'proposal_sent',
        'negotiation',
        'verbal_yes',
        'closed_won',
        'closed_lost',
      ]),
    );
    expect(keys.indexOf('discovery')).toBeLessThan(keys.indexOf('closed_won'));
  });

  it('FR-04.3: a card lands in its stage column and the column total includes it', async () => {
    const id = await dealFor(rep, repPrincipal, { amount: 250_000 });

    const board = await asUser(rep, () => h.boards.board(repPrincipal, 'services'));
    const discovery = board.columns.find((column) => column.key === 'discovery')!;

    expect(discovery.cards.map((card) => card.id)).toContain(id);
    expect(Number(discovery.totalBase)).toBeGreaterThanOrEqual(250_000);
  });

  it('FR-04.3: the weighted column total applies the stage probability', async () => {
    const board = await asUser(rep, () => h.boards.board(repPrincipal, 'services'));
    const discovery = board.columns.find((column) => column.key === 'discovery')!;

    // Discovery is 10%.
    expect(Number(discovery.weightedBase)).toBeCloseTo(
      Number(discovery.totalBase) * 0.1,
      2,
    );
  });

  it('FR-04.3: a rep does not see another owner\'s card or its value', async () => {
    const managerDeal = await dealFor(manager, managerPrincipal, {
      amount: 9_000_000,
      name: 'Manager-only deal',
    });

    const board = await asUser(rep, () => h.boards.board(repPrincipal, 'services'));
    const ids = board.columns.flatMap((column) =>
      column.cards.map((card) => card.id),
    );

    expect(ids).not.toContain(managerDeal);
    // And the total does not leak it either: the ACL is in the predicate, not
    // applied to the cards afterwards.
    expect(Number(board.totals.totalBase)).toBeLessThan(9_000_000);
  });

  it('FR-04.3: the board filters by minimum value', async () => {
    await dealFor(rep, repPrincipal, { amount: 10_000, name: 'Small deal' });
    const big = await dealFor(rep, repPrincipal, {
      amount: 5_000_000,
      name: 'Big deal',
    });

    const board = await asUser(rep, () =>
      h.boards.board(repPrincipal, 'services', { minAmount: 1_000_000 }),
    );
    const ids = board.columns.flatMap((column) =>
      column.cards.map((card) => card.id),
    );

    expect(ids).toContain(big);
    expect(board.columns.every((column) => column.count <= 1)).toBe(true);
  });

  it('FR-04.4: a stale card is flagged on the board', async () => {
    const id = await dealFor(rep, repPrincipal, { amount: 100_000 });
    await asSuperuser((client) =>
      client.query(
        `UPDATE opportunity
            SET stage_entered_at = now() - interval '30 days',
                last_activity_at = now() - interval '30 days'
          WHERE id = $1`,
        [id],
      ),
    );

    const board = await asUser(rep, () => h.boards.board(repPrincipal, 'services'));
    const card = board.columns
      .flatMap((column) => column.cards)
      .find((candidate) => candidate.id === id);

    expect(card?.stale).toBe(true);
  });

  // --- FR-04.6 the weighted forecast ---------------------------------------

  it('FR-04.6: the forecast weights each deal by its probability', async () => {
    const period = '2027-03-31';
    await dealFor(manager, managerPrincipal, {
      amount: 1_000_000,
      expectedClose: period,
      name: 'Weighted deal',
    });

    const buckets = await asUser(manager, () =>
      h.forecast.forecast(managerPrincipal, {
        granularity: 'month',
        from: '2027-03-01',
        to: '2027-03-31',
      }),
    );

    const march = buckets.find((bucket) => bucket.period === '2027-03-01');
    expect(march).toBeDefined();
    expect(Number(march!.weightedBase)).toBeCloseTo(
      Number(march!.totalBase) * 0.1,
      2,
    );
  });

  it('FR-04.6: commit and upside are separated by forecast category', async () => {
    const id = await dealFor(manager, managerPrincipal, {
      amount: 2_000_000,
      expectedClose: '2027-04-30',
      name: 'Commit deal',
    });
    await asUser(manager, () =>
      h.opportunities.update(managerPrincipal, id, {
        forecastCategory: 'commit',
      }),
    );

    const buckets = await asUser(manager, () =>
      h.forecast.forecast(managerPrincipal, {
        from: '2027-04-01',
        to: '2027-04-30',
      }),
    );

    const april = buckets.find((bucket) => bucket.period === '2027-04-01')!;
    expect(Number(april.commitBase)).toBeGreaterThanOrEqual(2_000_000);
  });

  it('FR-04.6: an omitted deal is excluded from the forecast entirely', async () => {
    const id = await dealFor(manager, managerPrincipal, {
      amount: 7_000_000,
      expectedClose: '2027-05-31',
      name: 'Omitted deal',
    });

    const before = await asUser(manager, () =>
      h.forecast.forecast(managerPrincipal, { from: '2027-05-01', to: '2027-05-31' }),
    );
    const beforeTotal = Number(before[0]?.totalBase ?? 0);

    await asUser(manager, () =>
      h.opportunities.update(managerPrincipal, id, {
        forecastCategory: 'omitted',
      }),
    );

    const after = await asUser(manager, () =>
      h.forecast.forecast(managerPrincipal, { from: '2027-05-01', to: '2027-05-31' }),
    );
    const afterTotal = Number(after[0]?.totalBase ?? 0);

    expect(beforeTotal - afterTotal).toBe(7_000_000);
  });

  it('FR-04.6: quarterly granularity buckets three months together', async () => {
    const buckets = await asUser(manager, () =>
      h.forecast.forecast(managerPrincipal, {
        granularity: 'quarter',
        from: '2027-01-01',
        to: '2027-06-30',
      }),
    );

    // Q1 and Q2 starts, never a month boundary in between.
    expect(buckets.every((bucket) => bucket.period.endsWith('-01-01') || bucket.period.endsWith('-04-01'))).toBe(
      true,
    );
  });

  it('FR-04.6: a rep\'s forecast covers only their own deals', async () => {
    await dealFor(manager, managerPrincipal, {
      amount: 4_000_000,
      expectedClose: '2027-07-31',
      name: 'Manager pipeline',
    });

    const repView = await asUser(rep, () =>
      h.forecast.forecast(repPrincipal, { from: '2027-07-01', to: '2027-07-31' }),
    );

    expect(Number(repView[0]?.totalBase ?? 0)).toBe(0);
  });

  // --- FR-09.5 quota and attainment ----------------------------------------

  it('FR-09.5: attainment is closed-won against the target for the period', async () => {
    await asUser(manager, () =>
      h.forecast.setQuota(managerPrincipal, {
        userId: rep,
        periodStart: '2027-01-01',
        periodEnd: '2027-12-31',
        targetAmountBase: 10_000_000,
      }),
    );

    const won = await dealFor(rep, repPrincipal, {
      amount: 2_500_000,
      expectedClose: '2027-06-30',
      name: 'Won deal',
    });
    await closeWon(won, rep, repPrincipal);
    await asSuperuser((client) =>
      client.query(`UPDATE opportunity SET won_at = '2027-06-30' WHERE id = $1`, [
        won,
      ]),
    );

    const attainment = await asUser(manager, () =>
      h.forecast.attainment(managerPrincipal, {
        userId: rep,
        periodStart: '2027-01-01',
      }),
    );

    expect(attainment).toHaveLength(1);
    expect(Number(attainment[0]!.closedWonBase)).toBe(2_500_000);
    expect(attainment[0]!.attainmentPct).toBe(25);
  });

  it('FR-09.5: re-stating a quota corrects it rather than doubling the target', async () => {
    await asUser(manager, () =>
      h.forecast.setQuota(managerPrincipal, {
        userId: rep,
        periodStart: '2028-01-01',
        periodEnd: '2028-12-31',
        targetAmountBase: 5_000_000,
      }),
    );
    await asUser(manager, () =>
      h.forecast.setQuota(managerPrincipal, {
        userId: rep,
        periodStart: '2028-01-01',
        periodEnd: '2028-12-31',
        targetAmountBase: 8_000_000,
      }),
    );

    const attainment = await asUser(manager, () =>
      h.forecast.attainment(managerPrincipal, {
        userId: rep,
        periodStart: '2028-01-01',
      }),
    );

    expect(attainment).toHaveLength(1);
    expect(Number(attainment[0]!.targetBase)).toBe(8_000_000);
  });

  it('FR-09.5: a team quota rolls up its members', async () => {
    await asUser(manager, () =>
      h.forecast.setQuota(managerPrincipal, {
        teamId: team,
        periodStart: '2029-01-01',
        periodEnd: '2029-12-31',
        targetAmountBase: 20_000_000,
      }),
    );

    const won = await dealFor(rep, repPrincipal, {
      amount: 3_000_000,
      name: 'Team won deal',
    });
    await closeWon(won, rep, repPrincipal);
    await asSuperuser((client) =>
      client.query(`UPDATE opportunity SET won_at = '2029-05-01' WHERE id = $1`, [
        won,
      ]),
    );

    const attainment = await asUser(manager, () =>
      h.forecast.attainment(managerPrincipal, {
        teamId: team,
        periodStart: '2029-01-01',
      }),
    );

    // The rep's win counts towards the team's quota, through their membership.
    expect(Number(attainment[0]!.closedWonBase)).toBe(3_000_000);
  });

  it('FR-09.5: attainment also reports the weighted open pipeline for the period', async () => {
    await asUser(manager, () =>
      h.forecast.setQuota(managerPrincipal, {
        userId: manager,
        periodStart: '2030-01-01',
        periodEnd: '2030-12-31',
        targetAmountBase: 1_000_000,
      }),
    );
    await dealFor(manager, managerPrincipal, {
      amount: 1_000_000,
      expectedClose: '2030-06-30',
      name: 'Open for quota',
    });

    const attainment = await asUser(manager, () =>
      h.forecast.attainment(managerPrincipal, {
        userId: manager,
        periodStart: '2030-01-01',
      }),
    );

    expect(Number(attainment[0]!.openWeightedBase)).toBeCloseTo(100_000, 2);
  });

  /** Drives a deal to Closed Won through the real gate. */
  async function closeWon(
    id: Uuid,
    owner: Uuid,
    principal: SecurityPrincipal,
  ): Promise<void> {
    const checklist = await asSuperuser((client) =>
      client.query<{ checklist: string[] }>(
        `SELECT checklist FROM stage WHERE id = $1`,
        [STAGE.servicesWon],
      ),
    );

    await asUser(owner, () =>
      h.stages.move(principal, id, {
        stageKey: 'closed_won',
        checklistConfirmed: checklist.rows[0]?.checklist ?? [],
        poNumber: `PO-${newId().slice(-8)}`,
      }),
    );
  }
});
