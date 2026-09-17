import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DomainEventType, type DomainEventEnvelope } from '@medro/shared';
import { newId, type Uuid } from '../src/shared-kernel/ids/uuidv7.js';
import type { SecurityPrincipal } from '../src/shared-kernel/security/principal.js';
import { asSuperuser, asUser, ROLE, seedUser } from './support/identity-fixture.js';
import {
  AUTOMATION_RULE,
  buildActivityHarness,
  SEEDED_TENANT,
  type ActivityHarness,
} from './support/activity-fixture.js';

/**
 * FR-08 automation rules, FR-13.1 notifications, FR-14.1/14.2 the audit view.
 *
 * The automation tests drive the real handler path — event in, engine run,
 * effects out — rather than calling the engine directly, because the thing most
 * likely to be wrong is the translation from an event's payload to the facts a
 * filter tests.
 */
describe('automation, notifications and the audit view', () => {
  let h: ActivityHarness;
  let manager: Uuid;
  let csm: Uuid;
  let rep: Uuid;
  let principal: SecurityPrincipal;

  const envelope = (
    type: string,
    payload: Record<string, unknown>,
  ): DomainEventEnvelope => ({
    id: newId(),
    type,
    occurredAt: new Date().toISOString(),
    tenantId: SEEDED_TENANT,
    aggregateType: 'test',
    aggregateId: newId(),
    actorId: null,
    correlationId: newId(),
    causationId: null,
    payload,
  });

  /** Drives one event through `cg-automation` exactly as the worker would. */
  const fire = async (
    eventType: string,
    payload: Record<string, unknown>,
    event = envelope(eventType, payload),
  ): Promise<DomainEventEnvelope> => {
    const handler = h.automationHandlers.handlers()[eventType];
    if (!handler) throw new Error(`no automation handler for ${eventType}`);

    await asUser(manager, () =>
      h.db.transaction('test.automation', (tx) => handler(event, tx)),
    );
    return event;
  };

  beforeAll(async () => {
    h = buildActivityHarness();

    manager = await seedUser({
      email: `auto.manager.${newId().slice(-8)}@medro.test`,
      roleId: ROLE.salesManager,
    });
    csm = await seedUser({
      email: `auto.csm.${newId().slice(-8)}@medro.test`,
      roleId: ROLE.customerSuccess,
    });
    rep = await seedUser({
      email: `auto.rep.${newId().slice(-8)}@medro.test`,
      roleId: ROLE.salesRep,
    });

    principal = (await asUser(manager, () =>
      h.access.loadPrincipal(manager, newId()),
    ))!;
  }, 120_000);

  afterAll(async () => {
    await h.close();
  });

  // --- FR-08 the seeded rules ---------------------------------------------

  it('FR-08: the six seeded rules are enabled and ordered', async () => {
    const rules = await asUser(manager, () => h.automation.list(principal));

    const byTrigger = rules.filter((rule) => rule.isSystem);
    expect(byTrigger.length).toBeGreaterThanOrEqual(6);

    const created = rules
      .filter((rule) => rule.trigger === 'lead.created')
      .sort((a, b) => a.position - b.position);
    expect(created.map((rule) => rule.action)).toEqual([
      'assign',
      'apply_playbook',
      'apply_playbook',
    ]);

    const idle = rules.filter((rule) => rule.trigger === 'deal.idle');
    expect(idle.every((rule) => rule.triggerDays === 14)).toBe(true);
  });

  // --- FR-08 filters -------------------------------------------------------

  it('FR-08: a rule fires only when every filter matches', async () => {
    const leadId = newId();

    await fire(DomainEventType.LeadCreated, {
      leadId,
      ownerId: rep,
      sourceKey: 'inbound',
      subSourceKey: 'inbound_website',
      businessLine: 'services',
    });

    const executions = await asUser(manager, () =>
      h.automation.executions(principal, { relatedId: leadId }),
    );

    const applied = executions.filter((row) => row.outcome === 'applied');
    const skipped = executions.filter((row) => row.outcome === 'skipped_filter');

    // The inbound playbook rule matched; the two MedroWorks trial rules did not.
    expect(applied.map((row) => row.ruleId)).toContain(
      AUTOMATION_RULE.inboundPlaybook,
    );
    expect(skipped.map((row) => row.ruleId)).toContain(AUTOMATION_RULE.trialToCsm);
  });

  it('FR-08: a skipped rule records WHICH filter did not match', async () => {
    const leadId = newId();

    await fire(DomainEventType.LeadCreated, {
      leadId,
      ownerId: rep,
      sourceKey: 'outbound',
      subSourceKey: 'outbound_linkedin',
      businessLine: 'services',
    });

    const executions = await asUser(manager, () =>
      h.automation.executions(principal, { relatedId: leadId }),
    );

    const skipped = executions.find(
      (row) => row.ruleId === AUTOMATION_RULE.inboundPlaybook,
    );
    expect(skipped?.outcome).toBe('skipped_filter');
    // "source_key was outbound, not inbound" is an answer; `false` is a shrug.
    expect(skipped?.detail).toMatchObject({ key: 'source_key' });
  });

  it('FR-08: an unresolvable fact counts as a mismatch, never as a match', async () => {
    const leadId = newId();

    // No sourceKey on the payload at all.
    await fire(DomainEventType.LeadCreated, { leadId, ownerId: rep });

    const executions = await asUser(manager, () =>
      h.automation.executions(principal, { relatedId: leadId }),
    );

    // A filter that treated "unknown" as matching would apply the inbound
    // playbook to every lead in the system.
    expect(
      executions.find((row) => row.ruleId === AUTOMATION_RULE.inboundPlaybook)
        ?.outcome,
    ).toBe('skipped_filter');
  });

  // --- FR-08 actions -------------------------------------------------------

  it('FR-08: apply_playbook creates the playbook\'s tasks', async () => {
    const leadId = newId();

    await fire(DomainEventType.LeadCreated, {
      leadId,
      ownerId: rep,
      sourceKey: 'inbound',
      subSourceKey: 'inbound_website',
      businessLine: 'services',
    });

    const { items } = await asUser(rep, async () => {
      const repPrincipal = (await h.access.loadPrincipal(rep, newId()))!;
      return h.tasks.list(repPrincipal, {
        relatedType: 'lead',
        relatedId: leadId,
      });
    });

    expect(items).toHaveLength(5);
    expect(items[0]!.assigneeId).toBe(rep);
  });

  it('FR-08: a trial sign-up is assigned to Customer Success and gets the trial playbook', async () => {
    // A real lead, because the assign action goes through LeadService.
    const leadId = await asUser(manager, async () => {
      const created = await h.leads.create({
        company: 'Trial Co',
        emails: [`trial.${newId().slice(-10)}@example.test`],
        sourceId: '01900000-0010-7000-8000-000000000007' as Uuid,
        subSourceId: '01900000-0011-7000-8000-00000000000c' as Uuid,
        businessLine: 'medroworks',
      });
      return 'leadId' in created ? (created.leadId as Uuid) : null;
    });

    expect(leadId).not.toBeNull();

    await fire(DomainEventType.LeadCreated, {
      leadId,
      ownerId: rep,
      sourceKey: 'product',
      subSourceKey: 'product_medroworks_trial',
      businessLine: 'medroworks',
    });

    const owner = await asSuperuser((client) =>
      client.query<{ owner_id: string }>(
        `SELECT owner_id FROM lead WHERE id = $1`,
        [leadId],
      ),
    );
    // Whoever the round robin picked, they hold the Customer Success role.
    const assignedRole = await asSuperuser((client) =>
      client.query<{ key: string }>(
        `SELECT r.key FROM app_user u JOIN role r ON r.id = u.role_id
          WHERE u.id = $1`,
        [owner.rows[0]!.owner_id],
      ),
    );
    expect(assignedRole.rows[0]!.key).toBe('customer_success');
    void csm;

    const tasks = await asSuperuser((client) =>
      client.query<{ total: string }>(
        `SELECT count(*)::text AS total FROM task WHERE related_id = $1`,
        [leadId],
      ),
    );
    expect(Number(tasks.rows[0]!.total)).toBe(4);
  });

  it('FR-08: an SLA breach notifies the manager, urgently', async () => {
    const leadId = newId();

    await fire(DomainEventType.SlaBreached, { leadId, ownerId: rep });

    const notification = await asSuperuser((client) =>
      client.query<{ urgent: boolean; user_id: string; email_due_at: Date }>(
        `SELECT urgent, user_id, email_due_at FROM notification
          WHERE related_id = $1 AND event_type = 'sla_breached'`,
        [leadId],
      ),
    );

    expect(notification.rowCount).toBeGreaterThan(0);
    expect(notification.rows[0]!.urgent).toBe(true);
  });

  // --- FR-08 idempotency ---------------------------------------------------

  it('FR-08: a redelivered event does NOT fire the same rule twice', async () => {
    const leadId = newId();
    const event = envelope(DomainEventType.LeadCreated, {
      leadId,
      ownerId: rep,
      sourceKey: 'inbound',
      subSourceKey: 'inbound_website',
      businessLine: 'services',
    });

    // The same envelope three times, exactly as at-least-once delivery would.
    await fire(DomainEventType.LeadCreated, {}, event);
    await fire(DomainEventType.LeadCreated, {}, event);
    await fire(DomainEventType.LeadCreated, {}, event);

    const executions = await asUser(manager, () =>
      h.automation.executions(principal, { relatedId: leadId }),
    );

    const applied = executions.filter(
      (row) =>
        row.ruleId === AUTOMATION_RULE.inboundPlaybook && row.outcome === 'applied',
    );
    expect(applied).toHaveLength(1);

    // And the effect happened once: five tasks, not fifteen.
    const tasks = await asSuperuser((client) =>
      client.query<{ total: string }>(
        `SELECT count(*)::text AS total FROM task WHERE related_id = $1`,
        [leadId],
      ),
    );
    expect(Number(tasks.rows[0]!.total)).toBe(5);
  });

  it('FR-08: two different events DO fire the same rule twice', async () => {
    const first = newId();
    const second = newId();

    for (const leadId of [first, second]) {
      await fire(DomainEventType.LeadCreated, {
        leadId,
        ownerId: rep,
        sourceKey: 'inbound',
        subSourceKey: 'inbound_website',
        businessLine: 'services',
      });
    }

    for (const leadId of [first, second]) {
      const tasks = await asSuperuser((client) =>
        client.query<{ total: string }>(
          `SELECT count(*)::text AS total FROM task WHERE related_id = $1`,
          [leadId],
        ),
      );
      expect(Number(tasks.rows[0]!.total)).toBe(5);
    }
  });

  // --- FR-08 the dry run ---------------------------------------------------

  it('FR-08: a dry run reports what would fire and changes nothing', async () => {
    const leadId = newId();

    const outcomes = await asUser(manager, () =>
      h.automation.dryRun(principal, {
        trigger: 'lead.created',
        payload: {
          relatedType: 'lead',
          relatedId: leadId,
          source_key: 'inbound',
          sub_source_key: 'inbound_website',
        },
      }),
    );

    expect(
      outcomes.find((outcome) => outcome.ruleId === AUTOMATION_RULE.inboundPlaybook)
        ?.outcome,
    ).toBe('applied');

    // Nothing was written: no tasks, and no execution rows.
    const tasks = await asSuperuser((client) =>
      client.query(`SELECT 1 FROM task WHERE related_id = $1`, [leadId]),
    );
    expect(tasks.rowCount).toBe(0);

    const executions = await asSuperuser((client) =>
      client.query(`SELECT 1 FROM automation_execution WHERE related_id = $1`, [
        leadId,
      ]),
    );
    expect(executions.rowCount).toBe(0);
  });

  it('FR-08: a disabled rule does not fire', async () => {
    await asUser(manager, () =>
      h.automation.update(principal, AUTOMATION_RULE.inboundPlaybook, {
        enabled: false,
      }),
    );

    const leadId = newId();
    await fire(DomainEventType.LeadCreated, {
      leadId,
      ownerId: rep,
      sourceKey: 'inbound',
      subSourceKey: 'inbound_website',
      businessLine: 'services',
    });

    const tasks = await asSuperuser((client) =>
      client.query(`SELECT 1 FROM task WHERE related_id = $1`, [leadId]),
    );
    expect(tasks.rowCount).toBe(0);

    await asUser(manager, () =>
      h.automation.update(principal, AUTOMATION_RULE.inboundPlaybook, {
        enabled: true,
      }),
    );
  });

  it('FR-08: a rule with malformed action params is refused at save time', async () => {
    await expect(
      asUser(manager, () =>
        h.automation.create(principal, {
          name: 'Broken',
          trigger: 'lead.created',
          action: 'apply_playbook',
          // Missing playbookKey.
          actionParams: { assigneeId: rep },
        }),
      ),
    ).rejects.toThrow();
  });

  // --- FR-13.1 notifications -----------------------------------------------

  it('FR-13.1: an assigned lead notifies its new owner in-app', async () => {
    const leadId = newId();
    const handler =
      h.notificationHandlers.handlers()[DomainEventType.LeadAssigned]!;

    await asUser(manager, () =>
      h.db.transaction('test.notify', (tx) =>
        handler(
          envelope(DomainEventType.LeadAssigned, {
            leadId,
            ownerId: rep,
            company: 'Northwind',
          }),
          tx,
        ),
      ),
    );

    const repPrincipal = (await asUser(rep, () =>
      h.access.loadPrincipal(rep, newId()),
    ))!;
    const { items, unreadCount } = await asUser(rep, () =>
      h.notifications.list(repPrincipal, { unreadOnly: true }),
    );

    expect(items.some((item) => item.relatedId === leadId)).toBe(true);
    expect(unreadCount).toBeGreaterThan(0);
  });

  it('FR-02.7 / FR-13.1: a lead no rep could take notifies each manager named on the event', async () => {
    const leadId = newId();
    const handler =
      h.notificationHandlers.handlers()[DomainEventType.LeadUnassignedAtCap]!;

    await asUser(manager, () =>
      h.db.transaction('test.notify.unassigned', (tx) =>
        handler(
          envelope(DomainEventType.LeadUnassignedAtCap, {
            leadId,
            company: 'Overflow Co',
            managerIds: [manager],
          }),
          tx,
        ),
      ),
    );

    const rows = await asSuperuser((client) =>
      client.query<{ user_id: string }>(
        `SELECT user_id FROM notification WHERE related_id = $1 AND event_type = 'lead.unassigned'`,
        [leadId],
      ),
    );
    expect(rows.rows.map((row) => row.user_id)).toEqual([manager]);
  });

  it('FR-13.1: a redelivered event does not notify twice', async () => {
    const leadId = newId();
    const handler =
      h.notificationHandlers.handlers()[DomainEventType.LeadAssigned]!;
    const event = envelope(DomainEventType.LeadAssigned, {
      leadId,
      ownerId: rep,
      company: 'Repeat Co',
    });

    for (let attempt = 0; attempt < 3; attempt += 1) {
      await asUser(manager, () =>
        h.db.transaction('test.notifyTwice', (tx) => handler(event, tx)),
      );
    }

    const rows = await asSuperuser((client) =>
      client.query(`SELECT 1 FROM notification WHERE related_id = $1`, [leadId]),
    );
    expect(rows.rowCount).toBe(1);
  });

  it('FR-13.1: an @mention is urgent and emailed immediately', async () => {
    const leadId = newId();
    const handler =
      h.notificationHandlers.handlers()[DomainEventType.ActivityLogged]!;

    await asUser(manager, () =>
      h.db.transaction('test.mention', (tx) =>
        handler(
          envelope(DomainEventType.ActivityLogged, {
            relatedType: 'lead',
            relatedId: leadId,
            mentions: [rep],
          }),
          tx,
        ),
      ),
    );

    const row = await asSuperuser((client) =>
      client.query<{ urgent: boolean; email_due_at: Date | null }>(
        `SELECT urgent, email_due_at FROM notification
          WHERE related_id = $1 AND event_type = 'mention'`,
        [leadId],
      ),
    );

    expect(row.rows[0]!.urgent).toBe(true);
    // Due now rather than in fifteen minutes — FR-13.1 says immediate.
    expect(row.rows[0]!.email_due_at!.getTime()).toBeLessThanOrEqual(Date.now() + 1000);
  });

  it('FR-13.1: switching a channel off stops the notification', async () => {
    const quietUser = await seedUser({
      email: `quiet.${newId().slice(-8)}@medro.test`,
      roleId: ROLE.salesRep,
    });
    const quietPrincipal = (await asUser(quietUser, () =>
      h.access.loadPrincipal(quietUser, newId()),
    ))!;

    await asUser(quietUser, () =>
      h.notifications.setPreference(quietPrincipal, {
        eventType: 'lead.assigned',
        channel: 'in_app',
        enabled: false,
      }),
    );

    const leadId = newId();
    const handler =
      h.notificationHandlers.handlers()[DomainEventType.LeadAssigned]!;
    await asUser(manager, () =>
      h.db.transaction('test.quiet', (tx) =>
        handler(
          envelope(DomainEventType.LeadAssigned, {
            leadId,
            ownerId: quietUser,
            company: 'Quiet Co',
          }),
          tx,
        ),
      ),
    );

    const rows = await asSuperuser((client) =>
      client.query(`SELECT 1 FROM notification WHERE related_id = $1`, [leadId]),
    );
    // Every channel off means the notification is not written at all, rather
    // than written into a bell the user asked not to ring.
    expect(rows.rowCount).toBe(0);
  });

  it('FR-13.1: preferences report the catalogue with the user\'s overrides', async () => {
    const preferences = await asUser(manager, () =>
      h.notifications.preferences(principal),
    );

    const sla = preferences.find((entry) => entry.eventType === 'sla.breached')!;
    expect(sla.urgent).toBe(true);
    expect(sla.channels.email).toBe(true);
    // Cut channels still appear, so a preference set for them survives.
    expect(sla.channels).toHaveProperty('slack');
  });

  it('FR-13.1: the digest collapses a burst into one email', async () => {
    const digestUser = await seedUser({
      email: `digest.${newId().slice(-8)}@medro.test`,
      roleId: ROLE.salesRep,
    });

    const handler =
      h.notificationHandlers.handlers()[DomainEventType.LeadAssigned]!;
    for (let index = 0; index < 3; index += 1) {
      await asUser(manager, () =>
        h.db.transaction('test.digest', (tx) =>
          handler(
            envelope(DomainEventType.LeadAssigned, {
              leadId: newId(),
              ownerId: digestUser,
              company: `Company ${index}`,
            }),
            tx,
          ),
        ),
      );
    }

    // Assignments are in-app only by default, so give this user email too.
    const digestPrincipal = (await asUser(digestUser, () =>
      h.access.loadPrincipal(digestUser, newId()),
    ))!;
    await asUser(digestUser, () =>
      h.notifications.setPreference(digestPrincipal, {
        eventType: 'lead.assigned',
        channel: 'email',
        enabled: true,
      }),
    );

    const leadId = newId();
    await asUser(manager, () =>
      h.db.transaction('test.digest2', (tx) =>
        handler(
          envelope(DomainEventType.LeadAssigned, {
            leadId,
            ownerId: digestUser,
            company: 'Emailed Co',
          }),
          tx,
        ),
      ),
    );

    // Pull the digest window into the past.
    await asSuperuser((client) =>
      client.query(
        `UPDATE notification SET email_due_at = now() - interval '1 minute'
          WHERE user_id = $1 AND emailed_at IS NULL AND email_due_at IS NOT NULL`,
        [digestUser],
      ),
    );

    const before = h.mail.sent.length;
    await h.notificationJobs.sweep();
    const sent = h.mail.sent.slice(before);

    // One email for that user, whatever it collected.
    expect(sent.filter((message) => message.to.startsWith('digest.'))).toHaveLength(
      1,
    );
  });

  it('FR-13.1: the digest does not send the same notification twice', async () => {
    const before = h.mail.sent.length;
    await h.notificationJobs.sweep();
    await h.notificationJobs.sweep();
    const firstPass = h.mail.sent.length - before;

    await h.notificationJobs.sweep();
    expect(h.mail.sent.length - before).toBe(firstPass);
  });

  it('FR-13.1: marking read clears the badge', async () => {
    const repPrincipal = (await asUser(rep, () =>
      h.access.loadPrincipal(rep, newId()),
    ))!;

    await asUser(rep, () => h.notifications.markAllRead(repPrincipal));
    const after = await asUser(rep, () =>
      h.notifications.unreadCount(repPrincipal),
    );

    expect(after).toBe(0);
  });

  // --- FR-14.1 / FR-14.2 the audit view ------------------------------------

  it('FR-14.1: the audit log is searchable by object and action', async () => {
    const created = await asUser(manager, () =>
      h.tasks.create(principal, { title: 'Audited task' }),
    );
    await asUser(manager, () => h.tasks.complete(principal, created.taskId));

    const page = await asUser(manager, () =>
      h.audit.search(principal, { objectType: 'task', objectId: created.taskId }),
    );

    expect(page.items.length).toBeGreaterThan(0);
    expect(page.items.every((entry) => entry.objectType === 'task')).toBe(true);
  });

  it('FR-14.1: the audit log is searchable by actor and date range', async () => {
    const page = await asUser(manager, () =>
      h.audit.search(principal, {
        actorId: manager,
        from: new Date(Date.now() - 3_600_000).toISOString(),
        limit: 10,
      }),
    );

    expect(page.items.every((entry) => entry.actorId === manager)).toBe(true);
  });

  it('FR-14.1: the audit log pages with a cursor', async () => {
    const first = await asUser(manager, () =>
      h.audit.search(principal, { limit: 2 }),
    );

    expect(first.items).toHaveLength(2);
    if (first.nextCursor) {
      const second = await asUser(manager, () =>
        h.audit.search(principal, { limit: 2, cursor: first.nextCursor! }),
      );
      const firstIds = new Set(first.items.map((entry) => entry.id));
      expect(second.items.every((entry) => !firstIds.has(entry.id))).toBe(true);
    }
  });

  it('FR-14.2: field history shows what changed on one record', async () => {
    const created = await asUser(manager, () =>
      h.automation.create(principal, {
        name: 'History rule',
        trigger: 'lead.created',
        action: 'create_task',
        actionParams: { title: 'From a rule' },
      }),
    );

    await asUser(manager, () =>
      h.automation.update(principal, created.ruleId, { name: 'Renamed rule' }),
    );

    const history = await asUser(manager, () =>
      h.audit.fieldHistory(principal, 'automation_rule', created.ruleId),
    );

    const rename = history.find((change) => change.field === 'name');
    expect(rename).toBeDefined();
    expect(rename!.to).toBe('Renamed rule');
    expect(rename!.actorId).toBe(manager);
  });

  it('FR-14.2: field history can be narrowed to one field', async () => {
    const created = await asUser(manager, () =>
      h.automation.create(principal, {
        name: 'Narrow rule',
        trigger: 'lead.created',
        action: 'create_task',
        actionParams: { title: 'From a rule' },
      }),
    );
    await asUser(manager, () =>
      h.automation.update(principal, created.ruleId, { name: 'Narrower' }),
    );

    const history = await asUser(manager, () =>
      h.audit.fieldHistory(principal, 'automation_rule', created.ruleId, {
        field: 'name',
      }),
    );

    expect(history.every((change) => change.field === 'name')).toBe(true);
  });
});
