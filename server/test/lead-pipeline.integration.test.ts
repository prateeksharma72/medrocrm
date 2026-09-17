import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { ValidationError } from '../src/shared-kernel/errors/problem.js';
import { newId, type Uuid } from '../src/shared-kernel/ids/uuidv7.js';
import { DomainEventType } from '@medro/shared';
import { asSuperuser, asUser, ROLE, seedUser } from './support/identity-fixture.js';
import {
  ASSIGNMENT_RULE,
  buildLeadHarness,
  leadInput,
  SOURCE,
  TERRITORY,
  type LeadHarness,
} from './support/lead-fixture.js';

/**
 * FR-02.7 (assignment), FR-02.8 (SLA), FR-02.9 (scoring) and FR-02.13
 * (conversion) — the parts of the lead module that turn a captured record into
 * worked pipeline.
 */
describe.runIf(inject('containersAvailable'))('lead: assignment, SLA, scoring', () => {
  let h: LeadHarness;
  let repOne: Uuid;
  let repTwo: Uuid;
  let repThree: Uuid;
  let csm: Uuid;

  /**
   * A source and a rule owned by THIS suite.
   *
   * The seeded `servicesIndia` rule was used at first, and it made these tests
   * depend on how many leads every other suite happened to create — because
   * those leads are assigned by the same rule and count against the same load
   * cap. The round-robin assertions then failed with `all_targets_at_cap` for
   * reasons that had nothing to do with assignment.
   *
   * A dedicated source, matched by a dedicated rule, makes the suite hermetic:
   * only leads this file creates can reach it.
   */
  let testSourceId: Uuid;
  let testRuleId: Uuid;

  beforeAll(async () => {
    h = buildLeadHarness();

    repOne = await seedUser({ email: 'rr.one@medro.test', roleId: ROLE.salesRep });
    repTwo = await seedUser({ email: 'rr.two@medro.test', roleId: ROLE.salesRep });
    repThree = await seedUser({ email: 'rr.three@medro.test', roleId: ROLE.salesRep });
    csm = await seedUser({ email: 'rr.csm@medro.test', roleId: ROLE.customerSuccess });

    testSourceId = newId();
    testRuleId = newId();

    await asSuperuser(async (client) => {
      await client.query(
        `INSERT INTO lead_source (id, tenant_id, parent_id, key, name)
         VALUES ($1, '01900000-0000-7000-8000-000000000001', $2,
                 'rr_test_source', 'Round robin test source')`,
        [testSourceId, SOURCE.inbound],
      );

      // Position 0 so it is matched before every seeded rule — but only by
      // leads carrying this suite's own source, so nothing else reaches it.
      await client.query(
        `INSERT INTO assignment_rule
           (id, tenant_id, name, position, source_id, strategy, open_lead_cap,
            created_at, updated_at)
         VALUES ($1, '01900000-0000-7000-8000-000000000001',
                 'Round robin test rule', 0, $2, 'round_robin', 50, now(), now())`,
        [testRuleId, testSourceId],
      );

      for (const [index, userId] of [repOne, repTwo, repThree].entries()) {
        await client.query(
          `INSERT INTO assignment_rule_target (rule_id, user_id, tenant_id, position)
           VALUES ($1, $2, '01900000-0000-7000-8000-000000000001', $3)`,
          [testRuleId, userId, index],
        );
      }

      // The seeded trial rule still needs a target for the ownership-by-source
      // test, which is deliberately about the SEEDED configuration.
      await client.query(
        `INSERT INTO assignment_rule_target (rule_id, user_id, tenant_id, position)
         VALUES ($1, $2, '01900000-0000-7000-8000-000000000001', 0)
         ON CONFLICT DO NOTHING`,
        [ASSIGNMENT_RULE.trialToCsm, csm],
      );
    });
  });

  afterAll(async () => {
    await h.close();
  });

  // --- FR-02.7 assignment -------------------------------------------------

  it('FR-02.7: 30 leads round-robin across 3 reps assign 10 each', async () => {
    // The FRD's own acceptance criterion, verbatim.
    await h.redis.del(`assign:rr:${testRuleId}`);

    const owners: (string | null)[] = [];
    for (let index = 0; index < 30; index += 1) {
      const outcome = await asUser(repOne, () =>
        h.assignment.decide(
          {
            businessLine: 'services',
            territoryId: TERRITORY.india,
            sourceId: testSourceId,
            subSourceId: null,
          },
          { consumeRoundRobin: true },
        ),
      );
      owners.push(outcome.ownerId);
    }

    const counts = new Map<string, number>();
    for (const owner of owners) {
      if (owner) counts.set(owner, (counts.get(owner) ?? 0) + 1);
    }

    expect(counts.get(repOne)).toBe(10);
    expect(counts.get(repTwo)).toBe(10);
    expect(counts.get(repThree)).toBe(10);
  });

  it('FR-02.7: a rep at their open-lead cap is skipped', async () => {
    // Give repTwo enough open leads to exceed a cap of 2.
    await asSuperuser(async (client) => {
      for (let index = 0; index < 3; index += 1) {
        await client.query(
          `INSERT INTO lead (id, tenant_id, owner_id, company, source_id, business_line, status)
           VALUES ($1, '01900000-0000-7000-8000-000000000001', $2, 'Cap Filler', $3, 'services', 'working')`,
          [newId(), repTwo, SOURCE.website],
        );
      }

      await client.query(
        `UPDATE assignment_rule SET open_lead_cap = 2 WHERE id = $1`,
        [testRuleId],
      );
    });

    await h.redis.del(`assign:rr:${testRuleId}`);

    const outcomes = [];
    for (let index = 0; index < 6; index += 1) {
      outcomes.push(
        await asUser(repOne, () =>
          h.assignment.decide(
            {
              businessLine: 'services',
              territoryId: TERRITORY.india,
              sourceId: testSourceId,
              subSourceId: null,
            },
            { consumeRoundRobin: true },
          ),
        ),
      );
    }

    // repTwo is never chosen, and is reported as skipped.
    expect(outcomes.map((o) => o.ownerId)).not.toContain(repTwo);
    expect(outcomes[0]?.skippedAtCap).toContain(repTwo);

    // The remaining two still share evenly — removing the capped rep BEFORE
    // the counter walks the pool is what keeps the distribution flat.
    const counts = new Map<string, number>();
    for (const outcome of outcomes) {
      if (outcome.ownerId) {
        counts.set(outcome.ownerId, (counts.get(outcome.ownerId) ?? 0) + 1);
      }
    }
    expect(counts.get(repOne)).toBe(3);
    expect(counts.get(repThree)).toBe(3);

    await asSuperuser((client) =>
      client.query(`UPDATE assignment_rule SET open_lead_cap = 50 WHERE id = $1`, [
        testRuleId,
      ]),
    );
  });

  it('FR-02.7: ownership by source sends MedroWorks trials to the CSM', async () => {
    const outcome = await asUser(repOne, () =>
      h.assignment.decide(
        {
          businessLine: 'medroworks',
          territoryId: TERRITORY.india,
          sourceId: SOURCE.trial,
          subSourceId: null,
        },
        { consumeRoundRobin: true },
      ),
    );

    expect(outcome.ownerId).toBe(csm);
    expect(outcome.ruleId).toBe(ASSIGNMENT_RULE.trialToCsm);
  });

  describe('FR-02.7 catch-all rule (no reps, no team)', () => {
    const TENANT = '01900000-0000-7000-8000-000000000001';
    let openSource: string;
    let cappedSource: string;
    let manager: Uuid;

    /** A rule with no targets and no team, matched only by its own source. */
    async function catchAll(key: string, cap: number | null): Promise<string> {
      const sourceId = newId();
      await asSuperuser(async (client) => {
        await client.query(
          `INSERT INTO lead_source (id, tenant_id, parent_id, key, name) VALUES ($1, $2, $3, $4, $4)`,
          [sourceId, TENANT, SOURCE.inbound, key],
        );
        await client.query(
          `INSERT INTO assignment_rule (id, tenant_id, name, position, source_id, strategy, open_lead_cap, created_at, updated_at)
           VALUES ($1, $2, $3, 0, $4, 'round_robin', $5, now(), now())`,
          [newId(), TENANT, key, sourceId, cap],
        );
      });
      return sourceId;
    }

    async function roleOf(userId: string | null): Promise<string | null> {
      if (!userId) return null;
      const rows = await asSuperuser((client) =>
        client.query<{ key: string }>('SELECT r.key FROM app_user u JOIN role r ON r.id = u.role_id WHERE u.id = $1', [userId]),
      );
      return rows.rows[0]?.key ?? null;
    }

    beforeAll(async () => {
      manager = await seedUser({ email: 'rr.manager@medro.test', roleId: ROLE.salesManager });
      openSource = await catchAll('rr_catch_all', null);
      cappedSource = await catchAll('rr_catch_all_capped', 0);
    });

    it('FR-02.7: a lead created by an admin round-robins across sales reps, never to a manager', async () => {
      const owners: (string | null)[] = [];
      for (let index = 0; index < 4; index += 1) {
        const result = await asUser(manager, () => h.leads.create(leadInput({ company: `Catch-all ${index}`, sourceId: openSource })));
        if (!('leadId' in result)) throw new Error('blocked');
        owners.push(result.ownerId);
      }

      for (const owner of owners) expect(await roleOf(owner)).toBe('sales_rep');
      expect(owners).not.toContain(manager);
      expect(new Set(owners).size).toBeGreaterThan(1);
    });

    it('FR-02.7: a sales rep who creates a lead under the catch-all keeps it', async () => {
      const result = await asUser(repTwo, () => h.leads.create(leadInput({ company: 'Own lead', sourceId: openSource })));
      if (!('leadId' in result)) throw new Error('blocked');
      expect(result.ownerId).toBe(repTwo);
    });

    it('FR-02.7: a CSM who creates a lead under the catch-all does not keep it — a rep does', async () => {
      const result = await asUser(csm, () => h.leads.create(leadInput({ company: 'CSM entered', sourceId: openSource })));
      if (!('leadId' in result)) throw new Error('blocked');
      expect(result.ownerId).not.toBe(csm);
      expect(await roleOf(result.ownerId)).toBe('sales_rep');
    });

    it('FR-02.7 / FR-02.8: every rep at cap leaves the lead unassigned, keeps its SLA, and tells the territory managers', async () => {
      const result = await asUser(manager, () => h.leads.create(leadInput({ company: 'Nobody free', sourceId: cappedSource })));
      if (!('leadId' in result)) throw new Error('blocked');
      expect(result.ownerId).toBeNull();

      const outbox = await asSuperuser((client) =>
        client.query<{ payload: { managerIds: string[]; skippedAtCap: string[] } }>(
          `SELECT payload FROM outbox WHERE event_type = $1 AND payload->>'leadId' = $2`,
          [DomainEventType.LeadUnassignedAtCap, result.leadId],
        ),
      );
      expect(outbox.rowCount).toBe(1);
      expect(outbox.rows[0]!.payload.managerIds).toContain(manager);
      expect(outbox.rows[0]!.payload.skippedAtCap).toContain(repOne);

      // FR-02.8: the SLA clock does not wait for an owner.
      const lead = await asSuperuser((client) =>
        client.query<{ sla_policy_id: string | null }>('SELECT sla_policy_id FROM lead WHERE id = $1', [result.leadId]),
      );
      expect(lead.rows[0]!.sla_policy_id).not.toBeNull();
    });
  });

  it('FR-02.7: rules are ordered and the first match wins', async () => {
    // The trial rule is position 1; the MedroWorks India round robin is 2. A
    // trial lead in India matches both and must take the first.
    const outcome = await asUser(repOne, () =>
      h.assignment.decide(
        {
          businessLine: 'medroworks',
          territoryId: TERRITORY.india,
          sourceId: SOURCE.trial,
          subSourceId: null,
        },
        { consumeRoundRobin: false },
      ),
    );
    expect(outcome.ruleId).toBe(ASSIGNMENT_RULE.trialToCsm);
  });

  it('FR-02.7: every assignment writes an audit entry naming the rule', async () => {
    const result = await asUser(repOne, () =>
      // The suite source, so the suite rule assigns it — the seeded rules
      // have no targets in a fresh database.
      h.leads.create(leadInput({ company: 'Audited Assignment', sourceId: testSourceId })),
    );
    if (!('leadId' in result)) throw new Error('blocked');

    const rows = await asSuperuser((client) =>
      client.query(
        `SELECT after FROM audit_event
          WHERE object_type = 'lead' AND object_id = $1
            AND after ? 'assignment'`,
        [result.leadId],
      ),
    );

    expect(rows.rowCount).toBe(1);
    expect(rows.rows[0].after.assignment.ruleId).toBeTruthy();
    expect(rows.rows[0].after.assignment.ownerId).toBe(result.ownerId);
  });

  it('FR-08.2: the simulator reports which rule a sample lead would hit', async () => {
    const outcome = await asUser(repOne, () =>
      h.assignment.decide(
        {
          businessLine: 'services',
          territoryId: TERRITORY.india,
          sourceId: testSourceId,
          subSourceId: null,
        },
        { consumeRoundRobin: false },
      ),
    );

    expect(outcome.ruleId).toBe(testRuleId);
    expect(outcome.reason).toBe('assigned');
  });

  it('FR-08.2: simulating does not advance the live rotation', async () => {
    // A simulator that consumed a slot would skew every real assignment that
    // followed it.
    await h.redis.del(`assign:rr:${testRuleId}`);

    for (let index = 0; index < 5; index += 1) {
      await asUser(repOne, () =>
        h.assignment.decide(
          {
            businessLine: 'services',
            territoryId: TERRITORY.india,
            sourceId: testSourceId,
            subSourceId: null,
          },
          { consumeRoundRobin: false },
        ),
      );
    }

    const counter = await h.redis.get(`assign:rr:${testRuleId}`);
    expect(counter).toBeNull();
  });

  it('FR-02.7: a manager override reassigns and is audited as manual', async () => {
    const result = await asUser(repOne, () =>
      h.leads.create(leadInput({ company: 'Override Target' })),
    );
    if (!('leadId' in result)) throw new Error('blocked');

    await asUser(repOne, () => h.leads.reassign(result.leadId, repThree));

    const row = await asSuperuser((client) =>
      client
        .query(`SELECT owner_id FROM lead WHERE id = $1`, [result.leadId])
        .then((r) => r.rows[0]),
    );
    expect(row.owner_id).toBe(repThree);

    const audit = await asSuperuser((client) =>
      client.query(
        `SELECT after FROM audit_event
          WHERE object_id = $1 AND after->'assignment'->>'ruleName' = 'manual override'`,
        [result.leadId],
      ),
    );
    expect(audit.rowCount).toBe(1);
  });

  // --- FR-02.8 SLA ---------------------------------------------------------

  it('FR-02.8: an inbound website lead gets the 2-business-hour policy', async () => {
    const policy = await asUser(repOne, () =>
      h.sla.policyFor({
        sourceId: SOURCE.website,
        subSourceId: null,
        businessLine: 'services',
      }),
    );
    expect(policy?.first_touch_minutes).toBe(120);
  });

  it('FR-02.8: a MedroWorks trial gets the tighter 1-hour policy', async () => {
    const policy = await asUser(repOne, () =>
      h.sla.policyFor({
        sourceId: SOURCE.trial,
        subSourceId: null,
        businessLine: 'medroworks',
      }),
    );
    expect(policy?.first_touch_minutes).toBe(60);
  });

  it('FR-02.8: an outbound lead has no SLA — the sequence cadence governs', async () => {
    const plan = await asUser(repOne, () =>
      h.sla.plan(
        {
          sourceId: SOURCE.apolloUae,
          subSourceId: null,
          businessLine: 'services',
          territoryId: TERRITORY.india,
        },
        new Date(),
      ),
    );
    expect(plan).toBeNull();
  });

  it('FR-02.8: a created lead carries a due date and two timer rows', async () => {
    const result = await asUser(repOne, () =>
      h.leads.create(leadInput({ company: 'SLA Timed' })),
    );
    if (!('leadId' in result)) throw new Error('blocked');

    expect(result.slaDueAt).not.toBeNull();

    const timers = await asSuperuser((client) =>
      client.query(`SELECT kind, fire_at FROM sla_timer WHERE lead_id = $1`, [
        result.leadId,
      ]),
    );

    expect(timers.rows.map((row) => row.kind).sort()).toEqual(['breach', 'warning']);
    // The warning is at 50% of the working time, so it fires first.
    const warning = timers.rows.find((row) => row.kind === 'warning')!;
    const breach = timers.rows.find((row) => row.kind === 'breach')!;
    expect(warning.fire_at.getTime()).toBeLessThan(breach.fire_at.getTime());
  });

  it('FR-02.8: the deadline uses business hours, not wall clock', async () => {
    // India works 09:30–18:30 (Appendix B). A lead arriving at 18:00 IST has
    // 30 minutes of working time left today, so the remaining 90 minutes burn
    // from 09:30 tomorrow and the deadline is 11:00 IST — not 20:00 tonight,
    // which is what wall-clock arithmetic would give.
    const eighteenHundredIst = new Date('2026-03-02T12:30:00.000Z');

    const plan = await asUser(repOne, () =>
      h.sla.plan(
        {
          sourceId: testSourceId,
          subSourceId: null,
          businessLine: 'services',
          territoryId: TERRITORY.india,
        },
        eighteenHundredIst,
      ),
    );

    expect(plan?.dueAt.toISOString()).toBe('2026-03-03T05:30:00.000Z'); // 11:00 IST
  });

  it('FR-02.8: an owner activity clears the timers', async () => {
    const result = await asUser(repOne, () =>
      h.leads.create(leadInput({ company: 'First Touch Co' })),
    );
    if (!('leadId' in result)) throw new Error('blocked');

    await asUser(repOne, () =>
      h.db.transaction('test.firstTouch', (tx) =>
        h.sla.recordFirstTouch(tx, result.leadId, new Date()),
      ),
    );

    const timers = await asSuperuser((client) =>
      client.query(
        `SELECT count(*)::int AS live FROM sla_timer
          WHERE lead_id = $1 AND cancelled_at IS NULL`,
        [result.leadId],
      ),
    );
    expect(timers.rows[0].live).toBe(0);
  });

  it('FR-02.8: recording first touch twice is idempotent', async () => {
    // The outbox redelivers; a second activity must not reopen a cleared timer.
    const result = await asUser(repOne, () =>
      h.leads.create(leadInput({ company: 'Twice Touched' })),
    );
    if (!('leadId' in result)) throw new Error('blocked');

    const first = await asUser(repOne, () =>
      h.db.transaction('test.touch1', (tx) =>
        h.sla.recordFirstTouch(tx, result.leadId, new Date()),
      ),
    );
    const second = await asUser(repOne, () =>
      h.db.transaction('test.touch2', (tx) =>
        h.sla.recordFirstTouch(tx, result.leadId, new Date()),
      ),
    );

    expect(first).toBe(true);
    expect(second).toBe(false);
  });

  it('FR-02.8: a breach is recorded only while the lead is untouched', async () => {
    const result = await asUser(repOne, () =>
      h.leads.create(leadInput({ company: 'Breach Co' })),
    );
    if (!('leadId' in result)) throw new Error('blocked');

    const breached = await asUser(repOne, () =>
      h.db.transaction('test.breach', (tx) => h.sla.recordBreach(tx, result.leadId)),
    );
    expect(breached).toBe(true);

    // A second breach attempt does nothing.
    const again = await asUser(repOne, () =>
      h.db.transaction('test.breach2', (tx) => h.sla.recordBreach(tx, result.leadId)),
    );
    expect(again).toBe(false);
  });

  it('FR-02.8: a touched lead cannot then breach', async () => {
    const result = await asUser(repOne, () =>
      h.leads.create(leadInput({ company: 'Touched Then Breach' })),
    );
    if (!('leadId' in result)) throw new Error('blocked');

    await asUser(repOne, () =>
      h.db.transaction('test.touch', (tx) =>
        h.sla.recordFirstTouch(tx, result.leadId, new Date()),
      ),
    );

    const breached = await asUser(repOne, () =>
      h.db.transaction('test.breach', (tx) => h.sla.recordBreach(tx, result.leadId)),
    );
    expect(breached).toBe(false);
  });

  // --- FR-02.9 scoring -----------------------------------------------------

  it('FR-02.9: the ICP bucket scores a matching lead from the seeded rules', async () => {
    const result = await asUser(repOne, () =>
      h.scoring.preview({
        leadId: 'preview',
        fields: {
          'cf.employee_count': 250,
          'cf.industry': 'bfsi',
          territory_code: 'IN',
          authority: 'VP Engineering',
        },
        engagementCounts: {},
      }),
    );

    // Appendix B: 20 + 10 + 10 + 10.
    expect(result.scoreIcp).toBe(50);
    expect(result.scoreEngagement).toBe(0);
    expect(result.score).toBe(50);
  });

  it('FR-02.9: an employee count outside 50–500 scores nothing for that rule', async () => {
    const result = await asUser(repOne, () =>
      h.scoring.preview({
        leadId: 'preview',
        fields: { 'cf.employee_count': 5000, territory_code: 'IN' },
        engagementCounts: {},
      }),
    );
    expect(result.scoreIcp).toBe(10); // territory only
  });

  it('FR-02.9: engagement events score and the email-open cap is honoured', async () => {
    const result = await asUser(repOne, () =>
      h.scoring.preview({
        leadId: 'preview',
        fields: {},
        // 10 opens at +2 would be 20, but Appendix B caps the rule at 10.
        engagementCounts: { email_open: 10, email_reply: 1 },
      }),
    );

    const open = result.breakdown.find((entry) => entry.key === 'email_open');
    expect(open?.points).toBe(10);
    expect(open?.capped).toBe(true);
    expect(result.scoreEngagement).toBe(25); // 10 capped + 15 reply
  });

  it('FR-02.9: each bucket caps at 50 independently', async () => {
    const result = await asUser(repOne, () =>
      h.scoring.preview({
        leadId: 'preview',
        fields: {},
        engagementCounts: {
          email_reply: 3, // 45
          meeting_booked: 2, // 40
          trial_activated: 1, // 20
        },
      }),
    );
    expect(result.scoreEngagement).toBe(50);
  });

  it('FR-02.9: an unsubscribe zeroes the engagement bucket without touching ICP', async () => {
    // Appendix B gives unsubscribe −50, which should take a lead out of Hot in
    // one step — but not make a good ICP fit pay for it.
    const result = await asUser(repOne, () =>
      h.scoring.preview({
        leadId: 'preview',
        fields: { territory_code: 'IN' },
        engagementCounts: { email_reply: 1, unsubscribe: 1 },
      }),
    );

    expect(result.scoreEngagement).toBe(0);
    expect(result.scoreIcp).toBe(10);
  });

  it('FR-02.9: a created lead is scored and a history row written', async () => {
    const result = await asUser(repOne, () =>
      h.leads.create(leadInput({ company: 'Scored Co' })),
    );
    if (!('leadId' in result)) throw new Error('blocked');

    await asUser(repOne, () =>
      h.db.transaction('test.score', (tx) =>
        h.scoring.recompute(tx, result.leadId, 'created'),
      ),
    );

    const history = await asUser(repOne, () => h.scoring.historyOf(result.leadId));
    expect(history).toHaveLength(1);
    expect(history[0]?.reason).toBe('created');
  });

  it('FR-02.9: recording an engagement changes the score and appends history', async () => {
    const result = await asUser(repOne, () =>
      h.leads.create(leadInput({ company: 'Engaged Co' })),
    );
    if (!('leadId' in result)) throw new Error('blocked');

    await asUser(repOne, () =>
      h.db.transaction('test.engage', async (tx) => {
        await h.scoring.recompute(tx, result.leadId, 'created');
        await h.scoring.recordEngagement(tx, result.leadId, 'meeting_booked');
        await h.scoring.recompute(tx, result.leadId, 'engagement');
      }),
    );

    const row = await asSuperuser((client) =>
      client
        .query(`SELECT score, score_engagement FROM lead WHERE id = $1`, [
          result.leadId,
        ])
        .then((r) => r.rows[0]),
    );

    expect(row.score_engagement).toBe(20);

    const history = await asUser(repOne, () => h.scoring.historyOf(result.leadId));
    expect(history).toHaveLength(2);
    expect(history[0]?.reason).toBe('engagement');
  });

  it('FR-02.9: an unknown operator in a rule condition scores zero, not an error', async () => {
    // ADR-07: conditions are data. An admin typo must cost that rule its
    // points, not take scoring down for every lead.
    await asSuperuser((client) =>
      client.query(
        `INSERT INTO scoring_rule
           (id, tenant_id, bucket, key, label, condition, points, position, created_at, updated_at)
         VALUES ($1, '01900000-0000-7000-8000-000000000001', 'icp', 'broken_rule',
                 'Broken', '{"field":"company","op":"regex","value":".*"}', 25, 50, now(), now())`,
        [newId()],
      ),
    );

    const result = await asUser(repOne, () =>
      h.scoring.preview({
        leadId: 'preview',
        fields: { company: 'Anything', territory_code: 'IN' },
        engagementCounts: {},
      }),
    );

    expect(result.breakdown.some((entry) => entry.key === 'broken_rule')).toBe(false);
    expect(result.scoreIcp).toBe(10);

    await asSuperuser((client) =>
      client.query(`DELETE FROM scoring_rule WHERE key = 'broken_rule'`),
    );
  });

  // --- FR-02.13 conversion -------------------------------------------------

  it('FR-02.13: converting creates a contact, an account and an opportunity', async () => {
    const leadId = await qualifiedLead('Convert Me Ltd', 'convert@convertme.test');

    const result = await asUser(repOne, () =>
      h.conversions.convert({ leadId, pipelineKey: 'services' }),
    );

    expect(result.accountId).toBeTruthy();
    expect(result.contactId).toBeTruthy();
    expect(result.opportunityId).toBeTruthy();

    const row = await asSuperuser((client) =>
      client
        .query(
          `SELECT status, converted_account_id, converted_contact_id,
                  converted_opportunity_id
             FROM lead WHERE id = $1`,
          [leadId],
        )
        .then((r) => r.rows[0]),
    );

    expect(row.status).toBe('converted');
    expect(row.converted_account_id).toBe(result.accountId);
    expect(row.converted_contact_id).toBe(result.contactId);
    expect(row.converted_opportunity_id).toBe(result.opportunityId);
  });

  it('FR-02.13: the opportunity starts at the first stage of the chosen pipeline', async () => {
    const leadId = await qualifiedLead('Stage One Ltd', 'stage@stageone.test');
    const result = await asUser(repOne, () =>
      h.conversions.convert({ leadId, pipelineKey: 'services' }),
    );

    const row = await asSuperuser((client) =>
      client
        .query(
          `SELECT s.key, s.probability FROM opportunity o
             JOIN stage s ON s.id = o.stage_id WHERE o.id = $1`,
          [result.opportunityId],
        )
        .then((r) => r.rows[0]),
    );

    expect(row.key).toBe('discovery');
    expect(row.probability).toBe(10);
  });

  it('FR-02.13: a second lead from the same domain attaches to the existing account', async () => {
    const first = await qualifiedLead('Shared Domain Ltd', 'one@shareddomain.test');
    const firstResult = await asUser(repOne, () =>
      h.conversions.convert({ leadId: first, pipelineKey: 'services' }),
    );
    expect(firstResult.accountWasCreated).toBe(true);

    const second = await qualifiedLead('Shared Domain Ltd', 'two@shareddomain.test');
    const secondResult = await asUser(repOne, () =>
      h.conversions.convert({ leadId: second, pipelineKey: 'services' }),
    );

    // The same company, not a second account — which is what FR-03.1 domain
    // uniqueness is for.
    expect(secondResult.accountWasCreated).toBe(false);
    expect(secondResult.accountId).toBe(firstResult.accountId);
  });

  it('FR-02.12: the qualification snapshot is copied onto the opportunity', async () => {
    const leadId = await qualifiedLead('Snapshot Ltd', 'snap@snapshot.test');
    const result = await asUser(repOne, () =>
      h.conversions.convert({ leadId, pipelineKey: 'services' }),
    );

    const row = await asSuperuser((client) =>
      client
        .query(`SELECT qualification FROM opportunity WHERE id = $1`, [
          result.opportunityId,
        ])
        .then((r) => r.rows[0]),
    );

    expect(row.qualification.budget).toBe('₹20 lakh');
    expect(row.qualification.authority).toBe('VP Engineering');
  });

  it('FR-02.12: editing the lead afterwards does not change the snapshot', async () => {
    // A copy, not a reference: the deal keeps what was true at conversion.
    const leadId = await qualifiedLead('Frozen Ltd', 'frozen@frozen.test');
    const result = await asUser(repOne, () =>
      h.conversions.convert({ leadId, pipelineKey: 'services' }),
    );

    await asSuperuser((client) =>
      client.query(`UPDATE lead SET budget = 'changed later' WHERE id = $1`, [leadId]),
    );

    const row = await asSuperuser((client) =>
      client
        .query(`SELECT qualification FROM opportunity WHERE id = $1`, [
          result.opportunityId,
        ])
        .then((r) => r.rows[0]),
    );
    expect(row.qualification.budget).toBe('₹20 lakh');
  });

  it('FR-02.13: the opportunity points back at the lead, preserving the timeline', async () => {
    const leadId = await qualifiedLead('Timeline Ltd', 'timeline@timeline.test');
    const result = await asUser(repOne, () =>
      h.conversions.convert({ leadId, pipelineKey: 'services' }),
    );

    const row = await asSuperuser((client) =>
      client
        .query(`SELECT converted_from_lead_id FROM opportunity WHERE id = $1`, [
          result.opportunityId,
        ])
        .then((r) => r.rows[0]),
    );
    expect(row.converted_from_lead_id).toBe(leadId);
  });

  it('FR-02.13: converting twice is refused', async () => {
    const leadId = await qualifiedLead('Once Only Ltd', 'once@onceonly.test');
    await asUser(repOne, () =>
      h.conversions.convert({ leadId, pipelineKey: 'services' }),
    );

    await expect(
      asUser(repOne, () => h.conversions.convert({ leadId, pipelineKey: 'services' })),
    ).rejects.toThrow();
  });

  it('FR-02.13: an unowned lead cannot be converted', async () => {
    // The opportunity owner is NOT NULL, and an unowned deal is one nobody
    // works.
    const leadId = await qualifiedLead('Unowned Ltd', 'unowned@unowned.test');
    await asSuperuser((client) =>
      client.query(`UPDATE lead SET owner_id = NULL WHERE id = $1`, [leadId]),
    );

    await expect(
      asUser(repOne, () => h.conversions.convert({ leadId, pipelineKey: 'services' })),
    ).rejects.toThrow(ValidationError);
  });

  it('FR-02.13: an unknown pipeline is refused', async () => {
    const leadId = await qualifiedLead('Bad Pipeline Ltd', 'bad@badpipeline.test');
    await expect(
      asUser(repOne, () =>
        h.conversions.convert({ leadId, pipelineKey: 'no_such_pipeline' }),
      ),
    ).rejects.toThrow(ValidationError);
  });

  it('FR-02.13: conversion publishes LeadConverted', async () => {
    const leadId = await qualifiedLead('Evented Ltd', 'evented@evented.test');
    const result = await asUser(repOne, () =>
      h.conversions.convert({ leadId, pipelineKey: 'services' }),
    );

    const rows = await asSuperuser((client) =>
      client.query(
        `SELECT payload FROM outbox
          WHERE aggregate_id = $1 AND event_type = 'lead.LeadConverted'`,
        [leadId],
      ),
    );

    expect(rows.rowCount).toBe(1);
    expect(rows.rows[0].payload.opportunityId).toBe(result.opportunityId);
  });

  it('FR-02.13: the amount converts to INR with the rate snapshotted', async () => {
    const leadId = await qualifiedLead('AED Deal Ltd', 'aed@aeddeal.test');
    const result = await asUser(repOne, () =>
      h.conversions.convert({
        leadId,
        pipelineKey: 'services',
        amount: 1000,
        currency: 'AED',
      }),
    );

    const row = await asSuperuser((client) =>
      client
        .query(
          `SELECT amount::text, amount_base::text, fx_rate::text
             FROM opportunity WHERE id = $1`,
          [result.opportunityId],
        )
        .then((r) => r.rows[0]),
    );

    // The rate is read from the table rather than hard-coded: the admin suite
    // legitimately adds a later AED rate, and pinning a number here would make
    // this test fail for a reason that has nothing to do with conversion.
    //
    // What matters is the INVARIANT — amount_base is amount times the rate
    // that was effective at write time, and the rate used is snapshotted onto
    // the row so a later change cannot restate the deal.
    const effective = await asSuperuser((client) =>
      client
        .query<{ rate: string }>(
          `SELECT rate_to_inr::text AS rate FROM currency_rate
            WHERE currency = 'AED' AND effective_from <= current_date
            ORDER BY effective_from DESC LIMIT 1`,
        )
        .then((r) => Number(r.rows[0]!.rate)),
    );

    expect(Number(row.amount)).toBe(1000);
    expect(Number(row.fx_rate)).toBe(effective);
    expect(Number(row.amount_base)).toBe(1000 * effective);
  });

  /** A lead in Qualified, which is the only status conversion accepts. */
  async function qualifiedLead(company: string, email: string): Promise<string> {
    const result = await asUser(repOne, () =>
      // testSourceId so the lead is assigned an owner — conversion refuses an
      // unowned lead, and the seeded rules have no targets.
      h.leads.create(leadInput({ company, emails: [email], sourceId: testSourceId }), {
        createAnyway: true,
        canOverrideDuplicates: true,
      }),
    );
    if (!('leadId' in result)) throw new Error('blocked');

    await asUser(repOne, () => h.leads.changeStatus(result.leadId, 'contacted'));
    await asUser(repOne, () =>
      h.leads.updateQualification(result.leadId, {
        budget: '₹20 lakh',
        authority: 'VP Engineering',
        need: 'Replacing greytHR',
        timeline: 'Q3 FY27',
      }),
    );
    await asUser(repOne, () => h.leads.changeStatus(result.leadId, 'qualified'));

    return result.leadId;
  }
});
