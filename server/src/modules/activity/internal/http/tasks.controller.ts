import { qs } from '../../../../shared-kernel/http/query-schemas.js';
import {
  Body,
  Controller,
  Get,
  Inject,
  Param,
  Patch,
  Post,
  Query,
} from '@nestjs/common';
import type { SecurityPrincipal } from '../../../../shared-kernel/security/principal.js';
import { CurrentUser, RequirePermission } from '../../../identity/index.js';
import {
  applyPlaybookRequestSchema,
  completeTaskRequestSchema,
  createTaskRequestSchema,
  updateTaskRequestSchema,
} from '../../dto/activity.dto.js';
import { PlaybookService } from '../service/playbook.service.js';
import { TaskService } from '../service/task.service.js';

/** NFR-04: every query is parsed. */
export const taskListQuerySchema = qs.object({
  assigneeId: qs.uuid(),
  status: qs.oneOf(['open', 'in_progress', 'completed', 'cancelled']),
  relatedType: qs.oneOf(['lead', 'contact', 'account', 'opportunity']),
  relatedId: qs.uuid(),
  overdue: qs.flag(),
  limit: qs.limit(),
});

/** `/api/v1/tasks` and `/api/v1/playbooks` — FR-05.4, FR-05.5. */
@Controller()
export class TasksController {
  constructor(
    @Inject(TaskService) private readonly tasks: TaskService,
    @Inject(PlaybookService) private readonly playbooks: PlaybookService,
  ) {}

  /**
   * My Tasks (FR-05.4).
   *
   * Returns the overdue count alongside the page, because the badge and the
   * list are always rendered together and a second round trip for a number is
   * a round trip nobody needed.
   */
  @Get('tasks')
  @RequirePermission('task.read')
  async list(
    @CurrentUser() principal: SecurityPrincipal,
    @Query() query: Record<string, unknown>,
  ) {
    const { assigneeId, status, relatedType, relatedId, overdue, limit } =
      taskListQuerySchema.parse(query);
    return this.tasks.list(principal, {
      assigneeId,
      status,
      relatedType,
      relatedId,
      overdueOnly: overdue ?? false,
      limit,
    });
  }

  @Post('tasks')
  @RequirePermission('task.write')
  async create(
    @CurrentUser() principal: SecurityPrincipal,
    @Body() body: unknown,
  ) {
    const input = createTaskRequestSchema.parse(body);
    return this.tasks.create(principal, {
      ...input,
      dueAt: input.dueAt ? new Date(input.dueAt) : null,
    });
  }

  @Patch('tasks/:id')
  @RequirePermission('task.write')
  async update(
    @CurrentUser() principal: SecurityPrincipal,
    @Param('id') id: string,
    @Body() body: unknown,
  ) {
    const patch = updateTaskRequestSchema.parse(body);
    await this.tasks.update(principal, id, {
      ...patch,
      ...(patch.dueAt !== undefined ? { dueAt: new Date(patch.dueAt) } : {}),
    });
    return { updated: true };
  }

  /**
   * FR-05.4: complete, optionally logging the activity that completed it, and
   * creating the next occurrence when the task recurs — all in one transaction.
   */
  @Post('tasks/:id/complete')
  @RequirePermission('task.write')
  async complete(
    @CurrentUser() principal: SecurityPrincipal,
    @Param('id') id: string,
    @Body() body: unknown,
  ) {
    const input = completeTaskRequestSchema.parse(body ?? {});
    return this.tasks.complete(principal, id, input.activity);
  }

  // --- FR-05.5 playbooks ---------------------------------------------------

  @Get('playbooks')
  @RequirePermission('task.read')
  async listPlaybooks(@CurrentUser() principal: SecurityPrincipal) {
    return this.playbooks.list(principal);
  }

  @Post('playbooks/apply')
  @RequirePermission('task.write')
  async applyPlaybook(
    @CurrentUser() principal: SecurityPrincipal,
    @Body() body: unknown,
  ) {
    const input = applyPlaybookRequestSchema.parse(body);
    return this.playbooks.apply(principal, input);
  }
}
