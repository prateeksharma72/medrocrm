import { Injectable } from '@nestjs/common';
import { DomainEventType } from '@medro/shared';
import { AuditWriter } from '../../../../shared-kernel/audit/audit.writer.js';
import { TenantDb, type TenantTransaction } from '../../../../shared-kernel/db/tenant-db.js';
import {
  ConflictError,
  NotFoundError,
  ValidationError,
} from '../../../../shared-kernel/errors/problem.js';
import { newId, type Uuid } from '../../../../shared-kernel/ids/uuidv7.js';
import { publish } from '../../../../shared-kernel/outbox/publish.js';
import type { SecurityPrincipal } from '../../../../shared-kernel/security/principal.js';
import { AccessService } from '../../../identity/index.js';
import type { RelatedType } from '../../dto/activity.dto.js';
import {
  hasMoreOccurrences,
  InvalidRecurrenceError,
  nextOccurrence,
  parseRecurrence,
} from '../domain/recurrence.js';
import { ActivityService } from './activity.service.js';

/**
 * Tasks and follow-ups (FR-05.4).
 *
 * "Task with type, due date-time, priority, assignee, related record,
 * reminders and recurrence. My Tasks with an overdue flag. Completing a task
 * can log an activity in the same call."
 *
 * Two decisions worth stating:
 *
 * **Completion and its activity commit together.** FR-05.4 asks for one call,
 * and the reason is not convenience: a task marked done whose activity failed
 * to write leaves a timeline that disagrees with the task list, and nobody ever
 * reconciles those by hand.
 *
 * **The next occurrence is created when the current one is completed**, not by
 * a scheduler walking every recurring task every night. A recurrence is a chain
 * of real rows — `recurrence_parent_id` links them — so "how many have
 * happened" is a count rather than a computation, and COUNT is honoured exactly.
 */
export interface CreateTaskInput {
  readonly title: string;
  readonly description?: string | null | undefined;
  readonly type?: string | undefined;
  readonly priority?: string | undefined;
  readonly assigneeId?: string | undefined;
  readonly assigneeTeamId?: string | null | undefined;
  readonly relatedType?: RelatedType | undefined;
  readonly relatedId?: string | undefined;
  readonly dueAt?: Date | null | undefined;
  readonly recurrence?: string | null | undefined;
  readonly recurrenceParentId?: string | null | undefined;
  readonly playbookStepId?: string | null | undefined;
  readonly remindMinutesBefore?: readonly number[] | undefined;
}

export interface TaskRow {
  id: string;
  title: string;
  description: string | null;
  type: string;
  priority: string;
  status: string;
  assigneeId: string;
  relatedType: string | null;
  relatedId: string | null;
  dueAt: Date | null;
  completedAt: Date | null;
  recurrence: string | null;
  overdue: boolean;
}

@Injectable()
export class TaskService {
  constructor(
    private readonly db: TenantDb,
    private readonly audit: AuditWriter,
    private readonly access: AccessService,
    private readonly activities: ActivityService,
  ) {}

  async create(
    principal: SecurityPrincipal,
    input: CreateTaskInput,
  ): Promise<{ taskId: Uuid }> {
    this.access.requirePermission(principal, 'task.write');
    this.assertRecurrenceValid(input.recurrence);

    return this.db.transaction('task.create', async (tx) =>
      this.createInTransaction(tx, {
        ...input,
        assigneeId: input.assigneeId ?? principal.userId,
      }),
    );
  }

  /**
   * Creates inside the caller's transaction.
   *
   * This is what the playbook applier, the automation engine and FR-04.9's
   * handoff all use — each of them is already inside a transaction that must
   * not leave half a task set behind.
   */
  async createInTransaction(
    tx: TenantTransaction,
    input: CreateTaskInput & { assigneeId: string },
  ): Promise<{ taskId: Uuid }> {
    const taskId = newId();

    await tx.client.query(
      `INSERT INTO task
         (id, tenant_id, title, description, type, priority, status,
          assignee_id, assignee_team_id, related_type, related_id, due_at,
          recurrence, recurrence_parent_id, playbook_step_id,
          created_at, created_by, updated_at, updated_by)
       VALUES ($1, $2, $3, $4, $5, $6, 'open', $7, $8, $9::related_type, $10,
               $11, $12, $13, $14, now(), $15, now(), $15)`,
      [
        taskId,
        tx.context.tenantId,
        input.title,
        input.description ?? null,
        input.type ?? 'follow_up',
        input.priority ?? 'normal',
        input.assigneeId,
        input.assigneeTeamId ?? null,
        input.relatedType ?? null,
        input.relatedId ?? null,
        input.dueAt ?? null,
        input.recurrence ?? null,
        input.recurrenceParentId ?? null,
        input.playbookStepId ?? null,
        tx.context.userId,
      ],
    );

    for (const minutes of input.remindMinutesBefore ?? []) {
      if (!input.dueAt) {
        throw new ValidationError([
          {
            field: 'remindMinutesBefore',
            code: 'due_date_required',
            detail: 'A reminder needs a due date to count back from.',
          },
        ]);
      }
      await tx.client.query(
        `INSERT INTO task_reminder (id, tenant_id, task_id, remind_at, channel)
         VALUES ($1, $2, $3, $4, 'in_app')`,
        [
          newId(),
          tx.context.tenantId,
          taskId,
          new Date(input.dueAt.getTime() - minutes * 60_000),
        ],
      );
    }

    await publish(tx, {
      type: DomainEventType.TaskCreated,
      aggregateType: 'task',
      aggregateId: taskId,
      payload: {
        taskId,
        title: input.title,
        assigneeId: input.assigneeId,
        relatedType: input.relatedType ?? null,
        relatedId: input.relatedId ?? null,
        dueAt: input.dueAt?.toISOString() ?? null,
        priority: input.priority ?? 'normal',
      },
    });

    return { taskId };
  }

  /**
   * Completes a task, optionally logging the activity that completed it, and
   * creating the next occurrence when the task recurs (FR-05.4).
   */
  async complete(
    principal: SecurityPrincipal,
    taskId: string,
    activity?: {
      type: 'call' | 'meeting' | 'demo' | 'note' | 'email';
      subject?: string | undefined;
      notes?: string | undefined;
      outcome?: string | undefined;
      durationSeconds?: number | undefined;
    },
  ): Promise<{ activityId: string | null; nextTaskId: string | null }> {
    this.access.requirePermission(principal, 'task.write');

    return this.db.transaction('task.complete', async (tx) => {
      const existing = await tx.client.query<{
        id: string;
        title: string;
        status: string;
        assignee_id: string;
        related_type: string | null;
        related_id: string | null;
        due_at: Date | null;
        recurrence: string | null;
        recurrence_parent_id: string | null;
        type: string;
        priority: string;
        description: string | null;
      }>(
        `SELECT id, title, status, assignee_id, related_type::text, related_id,
                due_at, recurrence, recurrence_parent_id, type, priority,
                description
           FROM task
          WHERE id = $1 AND deleted_at IS NULL
          FOR UPDATE`,
        [taskId],
      );

      const row = existing.rows[0];
      if (!row) throw new NotFoundError('Task', taskId);
      if (row.status === 'completed') {
        throw new ConflictError('That task is already completed.');
      }

      let activityId: string | null = null;

      if (activity && row.related_type && row.related_id) {
        const logged = await this.activities.logInTransaction(tx, {
          type: activity.type,
          relatedType: row.related_type as RelatedType,
          relatedId: row.related_id,
          subject: activity.subject ?? row.title,
          body: activity.notes ?? null,
          outcome: activity.outcome ?? null,
          durationSeconds: activity.durationSeconds ?? null,
          userId: principal.userId,
        });
        activityId = logged.activityId;
      }

      await tx.client.query(
        `UPDATE task
            SET status = 'completed', completed_at = now(),
                completion_activity_id = $2, updated_at = now(), updated_by = $3
          WHERE id = $1`,
        [taskId, activityId, principal.userId],
      );

      // Reminders for a completed task are noise. Cancelled rather than
      // deleted so the reminder that already fired stays in the record.
      await tx.client.query(
        `UPDATE task_reminder SET fired_at = now()
          WHERE task_id = $1 AND fired_at IS NULL`,
        [taskId],
      );

      const nextTaskId = await this.createNextOccurrence(tx, row, principal);

      await this.audit.write(tx, {
        action: 'update',
        objectType: 'task',
        objectId: taskId,
        before: { status: row.status },
        after: { status: 'completed', activityId, nextTaskId },
      });

      await publish(tx, {
        type: DomainEventType.TaskCompleted,
        aggregateType: 'task',
        aggregateId: taskId as Uuid,
        payload: {
          taskId,
          assigneeId: row.assignee_id,
          relatedType: row.related_type,
          relatedId: row.related_id,
          activityId,
          nextTaskId,
        },
      });

      return { activityId, nextTaskId };
    });
  }

  async update(
    principal: SecurityPrincipal,
    taskId: string,
    patch: Record<string, unknown>,
  ): Promise<void> {
    this.access.requirePermission(principal, 'task.write');
    if (typeof patch.recurrence === 'string') {
      this.assertRecurrenceValid(patch.recurrence);
    }

    await this.db.transaction('task.update', async (tx) => {
      const columns: Record<string, string> = {
        title: 'title',
        description: 'description',
        type: 'type',
        priority: 'priority',
        status: 'status',
        assigneeId: 'assignee_id',
        recurrence: 'recurrence',
      };

      const assignments: string[] = [];
      const values: unknown[] = [];
      for (const [key, column] of Object.entries(columns)) {
        if (patch[key] !== undefined) {
          values.push(patch[key]);
          assignments.push(`${column} = $${values.length}`);
        }
      }
      if (patch.dueAt !== undefined) {
        values.push(patch.dueAt);
        assignments.push(`due_at = $${values.length}::timestamptz`);
      }

      if (assignments.length === 0) {
        // An empty patch changes nothing, but it must still name a real task:
        // answering 200 for an id that does not exist tells the caller a
        // write succeeded that never happened.
        const exists = await tx.client.query(
          `SELECT 1 FROM task WHERE id = $1 AND deleted_at IS NULL`,
          [taskId],
        );
        if (exists.rowCount === 0) throw new NotFoundError('Task', taskId);
        return;
      }

      values.push(principal.userId);
      assignments.push(`updated_by = $${values.length}`);
      values.push(taskId);

      const updated = await tx.client.query(
        `UPDATE task SET ${assignments.join(', ')}, updated_at = now()
          WHERE id = $${values.length} AND deleted_at IS NULL`,
        values,
      );
      if (updated.rowCount === 0) throw new NotFoundError('Task', taskId);
    });
  }

  /**
   * My Tasks (FR-05.4).
   *
   * Overdue is computed, never stored: it is a function of the clock, and a
   * stored flag would be wrong every morning until something rewrote it.
   */
  async list(
    principal: SecurityPrincipal,
    options: {
      assigneeId?: string | undefined;
      status?: string | undefined;
      relatedType?: string | undefined;
      relatedId?: string | undefined;
      overdueOnly?: boolean | undefined;
      limit?: number | undefined;
    } = {},
  ): Promise<{ items: TaskRow[]; overdueCount: number }> {
    const scope = this.access.requirePermission(principal, 'task.read');

    // A rep sees their own tasks; a manager may ask for anyone's. Passing the
    // scope through the predicate rather than branching in code keeps the two
    // cases one query and one plan.
    const assignee =
      scope === 'all'
        ? (options.assigneeId ?? null)
        : (options.assigneeId ?? principal.userId);

    const result = await this.db.read('task.list', async ({ client }) =>
      client.query<{
        id: string;
        title: string;
        description: string | null;
        type: string;
        priority: string;
        status: string;
        assignee_id: string;
        related_type: string | null;
        related_id: string | null;
        due_at: Date | null;
        completed_at: Date | null;
        recurrence: string | null;
        overdue: boolean;
        overdue_count: string;
      }>(
        `SELECT t.id, t.title, t.description, t.type, t.priority, t.status,
                t.assignee_id, t.related_type::text, t.related_id, t.due_at,
                t.completed_at, t.recurrence,
                (t.due_at IS NOT NULL AND t.due_at < now()
                 AND t.status IN ('open','in_progress')) AS overdue,
                count(*) FILTER (
                  WHERE t.due_at IS NOT NULL AND t.due_at < now()
                    AND t.status IN ('open','in_progress')
                ) OVER ()::text AS overdue_count
           FROM task t
          WHERE t.tenant_id = current_setting('app.tenant_id')::uuid
            AND t.deleted_at IS NULL
            AND ($1::uuid IS NULL OR t.assignee_id = $1)
            AND ($2::text IS NULL OR t.status = $2)
            AND ($3::text IS NULL OR t.related_type::text = $3)
            AND ($4::uuid IS NULL OR t.related_id = $4)
            AND ($5::boolean IS NOT TRUE
                 OR (t.due_at < now() AND t.status IN ('open','in_progress')))
          ORDER BY (t.status = 'completed'), t.due_at ASC NULLS LAST
          LIMIT $6`,
        [
          assignee,
          options.status ?? null,
          options.relatedType ?? null,
          options.relatedId ?? null,
          options.overdueOnly ?? false,
          Math.min(options.limit ?? 100, 500),
        ],
      ),
    );

    return {
      items: result.rows.map((row) => ({
        id: row.id,
        title: row.title,
        description: row.description,
        type: row.type,
        priority: row.priority,
        status: row.status,
        assigneeId: row.assignee_id,
        relatedType: row.related_type,
        relatedId: row.related_id,
        dueAt: row.due_at,
        completedAt: row.completed_at,
        recurrence: row.recurrence,
        overdue: row.overdue,
      })),
      overdueCount: Number(result.rows[0]?.overdue_count ?? '0'),
    };
  }

  /**
   * Due reminders for the CURRENT tenant scope.
   *
   * Called inside `runAsSystem`, not across tenants. Outside a scope every RLS
   * policy evaluates to NULL and `crm_app` sees zero rows — no error, just
   * nothing — so a sweep that read across tenants would fire no reminders and
   * report success. `TenantDirectory` enumerates instead.
   */
  async dueReminders(): Promise<
    Array<{ id: string; tenantId: string; taskId: string; assigneeId: string; title: string }>
  > {
    const result = await this.db.read('task.dueReminders', async ({ client }) =>
      client.query<{
        id: string;
        tenant_id: string;
        task_id: string;
        assignee_id: string;
        title: string;
      }>(
        `SELECT r.id, r.tenant_id, r.task_id, t.assignee_id, t.title
           FROM task_reminder r
           JOIN task t ON t.id = r.task_id
          WHERE r.fired_at IS NULL
            AND r.remind_at <= now()
            AND t.deleted_at IS NULL
            AND t.status IN ('open', 'in_progress')
          ORDER BY r.remind_at
          LIMIT 500`,
      ),
    );

    return result.rows.map((row) => ({
      id: row.id,
      tenantId: row.tenant_id,
      taskId: row.task_id,
      assigneeId: row.assignee_id,
      title: row.title,
    }));
  }

  /** Claims a reminder. Returns false if another worker got there first. */
  async markReminderFired(
    tx: TenantTransaction,
    reminderId: string,
  ): Promise<boolean> {
    const claimed = await tx.client.query(
      `UPDATE task_reminder SET fired_at = now()
        WHERE id = $1 AND fired_at IS NULL`,
      [reminderId],
    );
    return (claimed.rowCount ?? 0) > 0;
  }

  // -------------------------------------------------------------------------
  // Internals
  // -------------------------------------------------------------------------

  private assertRecurrenceValid(rule: string | null | undefined): void {
    if (!rule) return;
    try {
      parseRecurrence(rule);
    } catch (error) {
      throw new ValidationError([
        {
          field: 'recurrence',
          code: 'invalid_recurrence',
          detail:
            error instanceof InvalidRecurrenceError
              ? error.message
              : 'That recurrence rule is not supported.',
        },
      ]);
    }
  }

  /**
   * Creates the next occurrence of a recurring task, if one is owed.
   *
   * The chain is counted rather than tracked: every occurrence carries
   * `recurrence_parent_id` pointing at the first, so COUNT is a `count(*)` and
   * cannot drift from reality the way a decrementing counter would.
   */
  private async createNextOccurrence(
    tx: TenantTransaction,
    completed: {
      id: string;
      title: string;
      description: string | null;
      type: string;
      priority: string;
      assignee_id: string;
      related_type: string | null;
      related_id: string | null;
      due_at: Date | null;
      recurrence: string | null;
      recurrence_parent_id: string | null;
    },
    principal: SecurityPrincipal,
  ): Promise<string | null> {
    if (!completed.recurrence || !completed.due_at) return null;

    const recurrence = parseRecurrence(completed.recurrence);
    const rootId = completed.recurrence_parent_id ?? completed.id;

    const so_far = await tx.client.query<{ total: string }>(
      `SELECT count(*)::text AS total FROM task
        WHERE id = $1 OR recurrence_parent_id = $1`,
      [rootId],
    );
    const occurrences = Number(so_far.rows[0]?.total ?? '1');

    if (!hasMoreOccurrences(recurrence, occurrences)) return null;

    // The anchor is the FIRST occurrence's due date, which is what keeps a
    // monthly task on the 31st after February has clamped it to the 28th.
    const anchorRow = await tx.client.query<{ due_at: Date | null }>(
      `SELECT due_at FROM task WHERE id = $1`,
      [rootId],
    );
    const anchor = anchorRow.rows[0]?.due_at ?? completed.due_at;

    const nextDue = nextOccurrence(recurrence, completed.due_at, anchor);

    const { taskId } = await this.createInTransaction(tx, {
      title: completed.title,
      description: completed.description,
      type: completed.type,
      priority: completed.priority,
      assigneeId: completed.assignee_id,
      relatedType: (completed.related_type as RelatedType | null) ?? undefined,
      relatedId: completed.related_id ?? undefined,
      dueAt: nextDue,
      recurrence: completed.recurrence,
      recurrenceParentId: rootId,
    });

    void principal;
    return taskId;
  }
}
