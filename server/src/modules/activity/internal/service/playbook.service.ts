import { Injectable } from '@nestjs/common';
import { TenantDb, type TenantTransaction } from '../../../../shared-kernel/db/tenant-db.js';
import { ConflictError, NotFoundError } from '../../../../shared-kernel/errors/problem.js';
import { newId, type Uuid } from '../../../../shared-kernel/ids/uuidv7.js';
import {
  addBusinessDays,
  type BusinessCalendar,
} from '../../../../shared-kernel/time/business-hours.js';
import type { SecurityPrincipal } from '../../../../shared-kernel/security/principal.js';
import { AccessService, UserService } from '../../../identity/index.js';
import { ConfigurationService } from '../../../admin/index.js';
import type { RelatedType } from '../../dto/activity.dto.js';
import { TaskService } from './task.service.js';

/**
 * Playbooks (FR-05.5).
 *
 * "A playbook is a named set of steps with relative due dates. Applying one to
 * a lead creates the tasks."
 *
 * The relative dates are **business** days in the assignee's own calendar, not
 * `now + n × 86400s`. A five-step inbound cadence applied on a Thursday must
 * not put step 2 on a Saturday, and a task due at 02:00 because that is when
 * the automation ran is a task nobody sees. `addBusinessDays` resolves both.
 *
 * Applying the same playbook to the same record twice is refused rather than
 * silently duplicating five tasks — `uq_playbook_application` makes that a
 * database guarantee, not a race.
 */
const ALWAYS_OPEN: BusinessCalendar = {
  timezone: 'Asia/Kolkata',
  week: [1, 2, 3, 4, 5, 6, 7].map((dayOfWeek) => ({
    dayOfWeek,
    opensAt: '00:00',
    closesAt: '23:59',
  })),
  holidays: [],
};

export interface PlaybookRow {
  id: string;
  key: string;
  name: string;
  description: string | null;
  appliesTo: string;
  steps: Array<{
    id: string;
    position: number;
    title: string;
    taskType: string;
    priority: string;
    offsetDays: number;
  }>;
}

@Injectable()
export class PlaybookService {
  constructor(
    private readonly db: TenantDb,
    private readonly access: AccessService,
    private readonly users: UserService,
    private readonly configuration: ConfigurationService,
    private readonly tasks: TaskService,
  ) {}

  async list(principal: SecurityPrincipal): Promise<PlaybookRow[]> {
    this.access.requirePermission(principal, 'task.read');

    const result = await this.db.read('playbook.list', async ({ client }) =>
      client.query<{
        id: string;
        key: string;
        name: string;
        description: string | null;
        applies_to: string;
        steps: PlaybookRow['steps'] | null;
      }>(
        `SELECT p.id, p.key, p.name, p.description, p.applies_to::text,
                coalesce(
                  jsonb_agg(
                    jsonb_build_object(
                      'id', s.id, 'position', s.position, 'title', s.title,
                      'taskType', s.task_type, 'priority', s.priority,
                      'offsetDays', s.offset_days
                    ) ORDER BY s.position
                  ) FILTER (WHERE s.id IS NOT NULL), '[]'::jsonb
                ) AS steps
           FROM playbook p
           LEFT JOIN playbook_step s ON s.playbook_id = p.id
          WHERE p.active = true
          GROUP BY p.id
          ORDER BY p.name`,
      ),
    );

    return result.rows.map((row) => ({
      id: row.id,
      key: row.key,
      name: row.name,
      description: row.description,
      appliesTo: row.applies_to,
      steps: row.steps ?? [],
    }));
  }

  async apply(
    principal: SecurityPrincipal,
    input: {
      playbookKey: string;
      relatedType: RelatedType;
      relatedId: string;
      assigneeId?: string | undefined;
    },
  ): Promise<{ applicationId: Uuid; taskIds: string[] }> {
    this.access.requirePermission(principal, 'task.write');

    return this.db.transaction('playbook.apply', async (tx) =>
      this.applyInTransaction(tx, {
        ...input,
        assigneeId: input.assigneeId ?? principal.userId,
      }),
    );
  }

  /**
   * Applies inside the caller's transaction — which is how the automation
   * engine uses it, so a rule that fires produces either the whole task set or
   * none of it.
   */
  async applyInTransaction(
    tx: TenantTransaction,
    input: {
      playbookKey: string;
      relatedType: RelatedType;
      relatedId: string;
      assigneeId: string;
    },
  ): Promise<{ applicationId: Uuid; taskIds: string[] }> {
    const found = await tx.client.query<{
      id: string;
      step_id: string;
      title: string;
      description: string | null;
      task_type: string;
      priority: string;
      offset_days: number;
    }>(
      `SELECT p.id, s.id AS step_id, s.title, s.description, s.task_type,
              s.priority, s.offset_days
         FROM playbook p
         JOIN playbook_step s ON s.playbook_id = p.id
        WHERE p.key = $1 AND p.active = true
        ORDER BY s.position`,
      [input.playbookKey],
    );

    if (found.rows.length === 0) {
      throw new NotFoundError('Playbook', input.playbookKey);
    }
    const playbookId = found.rows[0]!.id;

    const applicationId = newId();
    const claimed = await tx.client.query(
      `INSERT INTO playbook_application
         (id, tenant_id, playbook_id, related_type, related_id, applied_by,
          tasks_created)
       VALUES ($1, $2, $3, $4::related_type, $5, $6, $7)
       ON CONFLICT DO NOTHING`,
      [
        applicationId,
        tx.context.tenantId,
        playbookId,
        input.relatedType,
        input.relatedId,
        tx.context.userId,
        found.rows.length,
      ],
    );

    // Already applied. Refused rather than repeated: five duplicate tasks on
    // one lead is worse than an error a caller can read.
    if (claimed.rowCount === 0) {
      throw new ConflictError(
        `"${input.playbookKey}" has already been applied to this record.`,
      );
    }

    const calendar = await this.calendarFor(input.assigneeId);
    const from = new Date();
    const taskIds: string[] = [];

    for (const step of found.rows) {
      const { taskId } = await this.tasks.createInTransaction(tx, {
        title: step.title,
        description: step.description,
        type: step.task_type,
        priority: step.priority,
        assigneeId: input.assigneeId,
        relatedType: input.relatedType,
        relatedId: input.relatedId,
        dueAt: addBusinessDays(from, step.offset_days, calendar),
        playbookStepId: step.step_id,
      });
      taskIds.push(taskId);
    }

    return { applicationId, taskIds };
  }

  /**
   * The assignee's working calendar.
   *
   * Through `identity` and `admin`'s public services, never their tables. A
   * user with no territory gets an always-open calendar rather than an error:
   * a playbook that refused to apply because nobody had set a territory would
   * be a configuration gap presenting as a broken feature.
   */
  private async calendarFor(userId: string): Promise<BusinessCalendar> {
    const territory = await this.users.territoryOf(userId);
    if (!territory) return ALWAYS_OPEN;

    const week = await this.configuration.businessHoursFor(territory.territoryId);
    if (week.length === 0) return ALWAYS_OPEN;

    const holidays = await this.db.read('playbook.holidays', async ({ client }) =>
      client.query<{ on_date: string }>(
        `SELECT to_char(on_date, 'YYYY-MM-DD') AS on_date
           FROM holiday
          WHERE territory_id = $1
            AND on_date BETWEEN current_date - 1 AND current_date + 120`,
        [territory.territoryId],
      ),
    );

    return {
      timezone: territory.timezone,
      week: week.map((day) => ({
        dayOfWeek: day.dayOfWeek,
        opensAt: day.opensAt,
        closesAt: day.closesAt,
      })),
      holidays: holidays.rows.map((row) => row.on_date),
    };
  }
}
