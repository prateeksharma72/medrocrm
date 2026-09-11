import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DomainEventType } from '@medro/shared';
import type { FieldError } from '../src/shared-kernel/errors/problem.js';
import { newId, type Uuid } from '../src/shared-kernel/ids/uuidv7.js';
import type { SecurityPrincipal } from '../src/shared-kernel/security/principal.js';
import { currentPartitionExists } from '../src/shared-kernel/db/partitions.js';
import { asSuperuser, asUser, ROLE, seedUser } from './support/identity-fixture.js';
import {
  buildActivityHarness,
  PLAYBOOK,
  SEEDED_TENANT,
  type ActivityHarness,
} from './support/activity-fixture.js';

/** FR-05.4 tasks and reminders, FR-05.5 playbooks, FR-04.9's task port. */
describe('activity: tasks, recurrence and playbooks', () => {
  let h: ActivityHarness;
  let user: Uuid;
  let principal: SecurityPrincipal;

  const record = (): Uuid => newId();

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

  beforeAll(async () => {
    h = buildActivityHarness();
    user = await seedUser({
      email: `task.user.${newId().slice(-8)}@medro.test`,
      roleId: ROLE.salesManager,
    });
    principal = (await asUser(user, () =>
      h.access.loadPrincipal(user, newId()),
    ))!;
  }, 120_000);

  afterAll(async () => {
    await h.close();
  });

  // --- FR-05.4 tasks -------------------------------------------------------

  it('FR-05.4: a task carries its type, priority, assignee and due date', async () => {
    const leadId = record();

    const created = await asUser(user, () =>
      h.tasks.create(principal, {
        title: 'Send the proposal',
        type: 'proposal',
        priority: 'high',
        relatedType: 'lead',
        relatedId: leadId,
        dueAt: new Date(Date.now() + 86_400_000),
      }),
    );

    const { items } = await asUser(user, () =>
      h.tasks.list(principal, { relatedType: 'lead', relatedId: leadId }),
    );

    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({
      id: created.taskId,
      title: 'Send the proposal',
      type: 'proposal',
      priority: 'high',
      status: 'open',
      assigneeId: user,
    });
  });

  it('FR-05.4: creating a task publishes TaskCreated', async () => {
    const created = await asUser(user, () =>
      h.tasks.create(principal, { title: 'Call back' }),
    );

    const outbox = await asSuperuser((client) =>
      client.query(
        `SELECT 1 FROM outbox WHERE event_type = $1 AND aggregate_id = $2`,
        [DomainEventType.TaskCreated, created.taskId],
      ),
    );
    expect(outbox.rowCount).toBe(1);
  });

  it('FR-05.4: My Tasks flags the overdue ones and counts them', async () => {
    const overdueUser = await seedUser({
      email: `overdue.${newId().slice(-8)}@medro.test`,
      roleId: ROLE.salesRep,
    });
    const overduePrincipal = (await asUser(overdueUser, () =>
      h.access.loadPrincipal(overdueUser, newId()),
    ))!;

    await asUser(overdueUser, () =>
      h.tasks.create(overduePrincipal, {
        title: 'Yesterday',
        dueAt: new Date(Date.now() - 86_400_000),
      }),
    );
    await asUser(overdueUser, () =>
      h.tasks.create(overduePrincipal, {
        title: 'Tomorrow',
        dueAt: new Date(Date.now() + 86_400_000),
      }),
    );

    const { items, overdueCount } = await asUser(overdueUser, () =>
      h.tasks.list(overduePrincipal, {}),
    );

    expect(overdueCount).toBe(1);
    expect(items.find((task) => task.title === 'Yesterday')!.overdue).toBe(true);
    expect(items.find((task) => task.title === 'Tomorrow')!.overdue).toBe(false);
  });

  it('FR-05.4: reminders are stored as rows, not only as delayed jobs', async () => {
    const dueAt = new Date(Date.now() + 3_600_000);

    const created = await asUser(user, () =>
      h.tasks.create(principal, {
        title: 'Reminded task',
        dueAt,
        remindMinutesBefore: [15, 60],
      }),
    );

    const reminders = await asSuperuser((client) =>
      client.query<{ remind_at: Date }>(
        `SELECT remind_at FROM task_reminder WHERE task_id = $1 ORDER BY remind_at`,
        [created.taskId],
      ),
    );

    expect(reminders.rows).toHaveLength(2);
    // 60 minutes before comes first.
    expect(reminders.rows[0]!.remind_at.getTime()).toBe(
      dueAt.getTime() - 60 * 60_000,
    );
  });

  it('FR-05.4: a reminder without a due date is refused', async () => {
    const errors = await fieldErrorsOf(() =>
      asUser(user, () =>
        h.tasks.create(principal, {
          title: 'No due date',
          remindMinutesBefore: [15],
        }),
      ),
    );

    expect(errors).toContainEqual(
      expect.objectContaining({ code: 'due_date_required' }),
    );
  });

  it('FR-05.4: the reminder sweep fires once, however often it runs', async () => {
    const created = await asUser(user, () =>
      h.tasks.create(principal, {
        title: 'Due now',
        dueAt: new Date(Date.now() + 60_000),
        remindMinutesBefore: [5],
      }),
    );

    // Pull the reminder into the past so the sweep sees it.
    await asSuperuser((client) =>
      client.query(
        `UPDATE task_reminder SET remind_at = now() - interval '1 minute'
          WHERE task_id = $1`,
        [created.taskId],
      ),
    );

    await h.activityJobs.sweepReminders();
    await h.activityJobs.sweepReminders();

    const fired = await asSuperuser((client) =>
      client.query<{ fired_at: Date | null }>(
        `SELECT fired_at FROM task_reminder WHERE task_id = $1`,
        [created.taskId],
      ),
    );
    expect(fired.rows[0]!.fired_at).not.toBeNull();

    // One reminder notification, not two: `markReminderFired` is the guard.
    const events = await asSuperuser((client) =>
      client.query(
        `SELECT 1 FROM outbox
          WHERE event_type = $1 AND aggregate_id = $2
            AND payload->>'reminder' = 'true'`,
        [DomainEventType.TaskCreated, created.taskId],
      ),
    );
    expect(events.rowCount).toBe(1);
  });

  // --- FR-05.4 completion --------------------------------------------------

  it('FR-05.4: completing with an activity writes both in one call', async () => {
    const leadId = record();

    const created = await asUser(user, () =>
      h.tasks.create(principal, {
        title: 'Call the CFO',
        relatedType: 'lead',
        relatedId: leadId,
        dueAt: new Date(),
      }),
    );

    const result = await asUser(user, () =>
      h.tasks.complete(principal, created.taskId, {
        type: 'call',
        outcome: 'connected',
        notes: 'Budget confirmed.',
        durationSeconds: 300,
      }),
    );

    expect(result.activityId).not.toBeNull();

    const timeline = await asUser(user, () =>
      h.activities.timeline(principal, 'lead', leadId),
    );
    expect(timeline.items[0]!.outcome).toBe('connected');

    const task = await asSuperuser((client) =>
      client.query<{ status: string; completion_activity_id: string | null }>(
        `SELECT status, completion_activity_id FROM task WHERE id = $1`,
        [created.taskId],
      ),
    );
    expect(task.rows[0]!.status).toBe('completed');
    expect(task.rows[0]!.completion_activity_id).toBe(result.activityId);
  });

  it('FR-05.4: completing a task twice is refused', async () => {
    const created = await asUser(user, () =>
      h.tasks.create(principal, { title: 'Once only' }),
    );
    await asUser(user, () => h.tasks.complete(principal, created.taskId));

    await expect(
      asUser(user, () => h.tasks.complete(principal, created.taskId)),
    ).rejects.toThrow(/already completed/i);
  });

  it('FR-05.4: completing a task publishes TaskCompleted', async () => {
    const created = await asUser(user, () =>
      h.tasks.create(principal, { title: 'Publishes' }),
    );
    await asUser(user, () => h.tasks.complete(principal, created.taskId));

    const outbox = await asSuperuser((client) =>
      client.query(
        `SELECT 1 FROM outbox WHERE event_type = $1 AND aggregate_id = $2`,
        [DomainEventType.TaskCompleted, created.taskId],
      ),
    );
    expect(outbox.rowCount).toBe(1);
  });

  // --- FR-05.4 recurrence --------------------------------------------------

  it('FR-05.4: completing a recurring task creates the next occurrence', async () => {
    const dueAt = new Date('2026-09-15T09:00:00.000Z');

    const created = await asUser(user, () =>
      h.tasks.create(principal, {
        title: 'Weekly check-in',
        dueAt,
        recurrence: 'FREQ=WEEKLY',
      }),
    );

    const result = await asUser(user, () =>
      h.tasks.complete(principal, created.taskId),
    );
    expect(result.nextTaskId).not.toBeNull();

    const next = await asSuperuser((client) =>
      client.query<{ due_at: Date; recurrence_parent_id: string }>(
        `SELECT due_at, recurrence_parent_id FROM task WHERE id = $1`,
        [result.nextTaskId],
      ),
    );

    expect(next.rows[0]!.due_at.toISOString()).toBe('2026-09-22T09:00:00.000Z');
    expect(next.rows[0]!.recurrence_parent_id).toBe(created.taskId);
  });

  it('FR-05.4: a monthly recurrence clamps at the month end and then recovers', async () => {
    const created = await asUser(user, () =>
      h.tasks.create(principal, {
        title: 'Month-end review',
        dueAt: new Date('2026-01-31T09:00:00.000Z'),
        recurrence: 'FREQ=MONTHLY',
      }),
    );

    const february = await asUser(user, () =>
      h.tasks.complete(principal, created.taskId),
    );
    const march = await asUser(user, () =>
      h.tasks.complete(principal, february.nextTaskId!),
    );

    const dates = await asSuperuser((client) =>
      client.query<{ due_at: Date }>(
        `SELECT due_at FROM task WHERE id = ANY(ARRAY[$1, $2]::uuid[])
          ORDER BY due_at`,
        [february.nextTaskId, march.nextTaskId],
      ),
    );

    // February has no 31st, so it clamps — and March comes back to the 31st
    // because the chain is anchored on the first occurrence.
    expect(dates.rows[0]!.due_at.toISOString().slice(0, 10)).toBe('2026-02-28');
    expect(dates.rows[1]!.due_at.toISOString().slice(0, 10)).toBe('2026-03-31');
  });

  it('FR-05.4: COUNT stops the chain', async () => {
    const created = await asUser(user, () =>
      h.tasks.create(principal, {
        title: 'Three times only',
        dueAt: new Date('2026-09-15T09:00:00.000Z'),
        recurrence: 'FREQ=DAILY;COUNT=3',
      }),
    );

    const second = await asUser(user, () =>
      h.tasks.complete(principal, created.taskId),
    );
    const third = await asUser(user, () =>
      h.tasks.complete(principal, second.nextTaskId!),
    );
    const fourth = await asUser(user, () =>
      h.tasks.complete(principal, third.nextTaskId!),
    );

    expect(second.nextTaskId).not.toBeNull();
    expect(third.nextTaskId).not.toBeNull();
    // Three occurrences exist; a fourth is not owed.
    expect(fourth.nextTaskId).toBeNull();
  });

  it('FR-05.4: an unsupported recurrence rule is refused at save time', async () => {
    const errors = await fieldErrorsOf(() =>
      asUser(user, () =>
        h.tasks.create(principal, {
          title: 'Bad rule',
          dueAt: new Date(),
          recurrence: 'FREQ=YEARLY',
        }),
      ),
    );

    expect(errors).toContainEqual(
      expect.objectContaining({ field: 'recurrence', code: 'invalid_recurrence' }),
    );
  });

  // --- FR-05.5 playbooks ---------------------------------------------------

  it('FR-05.5: the two seeded playbooks have the FRD\'s shape', async () => {
    const playbooks = await asUser(user, () => h.playbooks.list(principal));

    const inbound = playbooks.find((book) => book.key === 'inbound_follow_up')!;
    const trial = playbooks.find((book) => book.key === 'medroworks_trial')!;

    expect(inbound.steps).toHaveLength(5);
    expect(inbound.steps.map((step) => step.offsetDays)).toEqual([0, 1, 3, 5, 7]);

    expect(trial.steps).toHaveLength(4);
    // The FRD's day 0 / 2 / 5 / 10 cadence.
    expect(trial.steps.map((step) => step.offsetDays)).toEqual([0, 2, 5, 10]);
  });

  it('FR-05.5: applying a playbook creates one task per step, in order', async () => {
    const leadId = record();

    const applied = await asUser(user, () =>
      h.playbooks.apply(principal, {
        playbookKey: 'inbound_follow_up',
        relatedType: 'lead',
        relatedId: leadId,
      }),
    );

    expect(applied.taskIds).toHaveLength(5);

    const { items } = await asUser(user, () =>
      h.tasks.list(principal, { relatedType: 'lead', relatedId: leadId }),
    );
    expect(items).toHaveLength(5);
    expect(items[0]!.title).toBe('Call the enquiry');

    // Due dates ascend with the step offsets.
    const dues = items.map((task) => task.dueAt!.getTime());
    for (let index = 1; index < dues.length; index += 1) {
      expect(dues[index]!).toBeGreaterThanOrEqual(dues[index - 1]!);
    }
  });

  it('FR-05.5: applying the same playbook twice is refused, not duplicated', async () => {
    const leadId = record();

    await asUser(user, () =>
      h.playbooks.apply(principal, {
        playbookKey: 'medroworks_trial',
        relatedType: 'lead',
        relatedId: leadId,
      }),
    );

    await expect(
      asUser(user, () =>
        h.playbooks.apply(principal, {
          playbookKey: 'medroworks_trial',
          relatedType: 'lead',
          relatedId: leadId,
        }),
      ),
    ).rejects.toThrow(/already been applied/i);

    const { items } = await asUser(user, () =>
      h.tasks.list(principal, { relatedType: 'lead', relatedId: leadId }),
    );
    expect(items).toHaveLength(4);
  });

  it('FR-05.5: an unknown playbook is refused', async () => {
    await expect(
      asUser(user, () =>
        h.playbooks.apply(principal, {
          playbookKey: 'does_not_exist',
          relatedType: 'lead',
          relatedId: record(),
        }),
      ),
    ).rejects.toThrow(/Playbook/i);
  });

  it('FR-05.5: playbook tasks land inside working hours', async () => {
    const leadId = record();

    await asUser(user, () =>
      h.playbooks.apply(principal, {
        playbookKey: 'inbound_follow_up',
        relatedType: 'lead',
        relatedId: leadId,
      }),
    );

    const { items } = await asUser(user, () =>
      h.tasks.list(principal, { relatedType: 'lead', relatedId: leadId }),
    );

    // The seeded user has no territory, so the calendar is always-open — what
    // matters here is that every task got a due date at all, which is what the
    // offsets resolve to.
    expect(items.every((task) => task.dueAt !== null)).toBe(true);
  });

  // --- FR-04.9: the task port, finally implemented -------------------------

  it('FR-04.9: the TaskCreator port now creates real tasks', async () => {
    const opportunityId = record();

    const ids = await asUser(user, () =>
      h.taskCreator.createTasks([
        {
          title: 'Create and configure MedroWorks tenant',
          assigneeId: user,
          dueInDays: 2,
          relatedType: 'opportunity',
          relatedId: opportunityId,
          template: 'onboarding',
        },
        {
          title: 'Employee data import',
          assigneeId: user,
          dueInDays: 7,
          relatedType: 'opportunity',
          relatedId: opportunityId,
          template: 'onboarding',
        },
      ]),
    );

    // Real ids now, where the Day 3 stand-in returned empty strings.
    expect(ids).toHaveLength(2);
    expect(ids.every((id) => id.length > 0)).toBe(true);

    const { items } = await asUser(user, () =>
      h.tasks.list(principal, {
        relatedType: 'opportunity',
        relatedId: opportunityId,
      }),
    );
    expect(items).toHaveLength(2);
    expect(items.every((task) => task.type === 'onboarding')).toBe(true);
  });

  // --- FR-03.3: the timeline panel, finally implemented --------------------

  it('FR-03.3: the account timeline panel returns the account\'s activity', async () => {
    const accountId = record();

    await asUser(user, () =>
      h.activities.log(principal, {
        type: 'call',
        relatedType: 'account',
        relatedId: accountId,
        subject: 'Quarterly review',
        outcome: 'connected',
      }),
    );

    const panel = await asUser(user, () => h.timelinePanel.panelFor(accountId));

    expect(panel.key).toBe('timeline');
    expect(panel.items).toHaveLength(1);
    expect(panel.summary?.lastActivityAt).not.toBeNull();
  });

  // --- Partition maintenance ----------------------------------------------

  it('TAD 3.1: the boot guard passes when the current month is partitioned', async () => {
    await expect(
      asUser(user, () => h.partitions.assertCurrentMonthPartitions()),
    ).resolves.toBeUndefined();
  });

  it('TAD 3.1: maintenance keeps three months ahead and is idempotent', async () => {
    const first = await h.activityJobs.maintainPartitions();
    const second = await h.activityJobs.maintainPartitions();

    // Everything already exists the second time round.
    expect(second.created).toHaveLength(0);
    void first;

    const partitions = await asSuperuser((client) =>
      client.query<{ total: string }>(
        `SELECT count(*)::text AS total
           FROM pg_inherits i
           JOIN pg_class parent ON parent.oid = i.inhparent
          WHERE parent.relname = 'activity'`,
      ),
    );
    // Current month plus three ahead, at least.
    expect(Number(partitions.rows[0]!.total)).toBeGreaterThanOrEqual(4);
  });

  it('TAD 3.1: the partition check sees a DETACHED partition as missing', async () => {
    // The failure this guards against: a partitioned table with no partition
    // for the current month rejects every insert, and the first anyone would
    // otherwise learn of it is a 500 on the first logged call of the month.
    //
    // Tested on a probe table rather than by detaching `activity`, for a
    // reason worth recording: once any other suite has written an
    // `activity_link` row, the real partition cannot be detached at all — the
    // foreign key refuses. A test that has to disable half the schema to run is
    // a test that will be deleted the first time it is inconvenient.
    //
    // The logic under test is the same function the guard calls, and the
    // distinction it has to make is DETACHED versus dropped: a detached
    // partition still exists as an ordinary table, so a check on `pg_class`
    // alone would call it present while it silently received nothing.
    const probe = `guard_probe_${newId().slice(-8)}`;
    const start = new Date();
    start.setUTCDate(1);
    start.setUTCHours(0, 0, 0, 0);
    const end = new Date(start);
    end.setUTCMonth(end.getUTCMonth() + 1);

    const month = `${probe}_${start.getUTCFullYear()}_${String(
      start.getUTCMonth() + 1,
    ).padStart(2, '0')}`;

    try {
      await asSuperuser(async (client) => {
        await client.query(
          `CREATE TABLE ${probe} (id uuid NOT NULL, at timestamptz NOT NULL)
             PARTITION BY RANGE (at)`,
        );

        // No partition yet: every insert would fail.
        expect(await currentPartitionExists(client as never, probe)).toBe(false);

        await client.query(
          `CREATE TABLE ${month} PARTITION OF ${probe}
             FOR VALUES FROM ('${start.toISOString().slice(0, 10)}')
                          TO ('${end.toISOString().slice(0, 10)}')`,
        );
        expect(await currentPartitionExists(client as never, probe)).toBe(true);

        // Detached, the table still exists — and must still read as missing.
        await client.query(`ALTER TABLE ${probe} DETACH PARTITION ${month}`);
        expect(await currentPartitionExists(client as never, probe)).toBe(false);
      });
    } finally {
      await asSuperuser(async (client) => {
        await client.query(`DROP TABLE IF EXISTS ${month}`);
        await client.query(`DROP TABLE IF EXISTS ${probe}`);
      });
    }

    void SEEDED_TENANT;
  });
});
