import { qs } from '../../../../shared-kernel/http/query-schemas.js';
import {
  Body,
  Controller,
  Get,
  HttpCode,
  Inject,
  Param,
  Patch,
  Post,
  Query,
} from '@nestjs/common';
import { z } from 'zod';
import type { Uuid } from '../../../../shared-kernel/ids/uuidv7.js';
import type { SecurityPrincipal } from '../../../../shared-kernel/security/principal.js';
import { CurrentUser, RequirePermission } from '../../../identity/index.js';
import { BoardService } from '../service/board.service.js';
import { PipelineConfigService } from '../service/pipeline-config.service.js';

/** NFR-04: every query is parsed. */
export const boardQuerySchema = qs.object({
  ownerId: qs.uuid(),
  territoryId: qs.uuid(),
  businessLine: qs.oneOf(['services', 'medroworks', 'both']),
  minAmount: qs.nonNegative(),
});

/**
 * `/api/v1/pipelines` — FR-04.1.
 *
 * Reading is open to any authenticated user: a rep needs stage names and
 * probabilities to render the board. Writing requires `pipeline.configure`,
 * which FRD 3.3 gives to Super Admin and, uniquely among configuration
 * capabilities, to Manager as well ("Configure pipelines/fields: Pipelines").
 * That is exactly why it is a separate permission from `field.configure`.
 */
export const stageSchema = z.object({
  name: z.string().min(1).max(120),
  key: z.string().regex(/^[a-z][a-z0-9_]{0,62}$/),
  position: z.number().int().min(0).max(999),
  probability: z.number().int().min(0).max(100),
  kind: z.enum(['open', 'won', 'lost']).optional(),
  requiredFields: z.array(z.string().max(63)).max(50).optional(),
  checklist: z.array(z.string().max(200)).max(50).optional(),
  stagnationDays: z.number().int().min(1).max(365).nullish(),
});

export const updateStageSchema = stageSchema
  .pick({
    name: true,
    position: true,
    probability: true,
    requiredFields: true,
    checklist: true,
    stagnationDays: true,
  })
  .partial();

@Controller('pipelines')
export class PipelinesController {
  constructor(
    @Inject(PipelineConfigService)
    private readonly pipelines: PipelineConfigService,
    @Inject(BoardService) private readonly boards: BoardService,
  ) {}

  @Get()
  async list() {
    return this.pipelines.list();
  }

  @Get(':key')
  async byKey(@Param('key') key: string) {
    return this.pipelines.byKey(key);
  }

  /**
   * The Kanban board (FR-04.3) — every stage of the pipeline with its cards
   * and its totals, empty columns included.
   *
   * Declared before the stage routes only for readability; Nest matches on the
   * full path, and `:key/board` cannot collide with `:key/stages`.
   */
  @Get(':key/board')
  @RequirePermission('deal.read')
  async board(
    @CurrentUser() principal: SecurityPrincipal,
    @Param('key') key: string,
    @Query() query: Record<string, unknown>,
  ) {
    const { ownerId, territoryId, businessLine, minAmount } = boardQuerySchema.parse(query);
    return this.boards.board(principal, key, { ownerId, territoryId, businessLine, minAmount });
  }

  @Post(':key/stages')
  @RequirePermission('pipeline.configure')
  async addStage(
    @Param('key') key: string,
    @Body() body: unknown,
  ): Promise<{ id: string }> {
    const input = stageSchema.parse(body);
    const id = await this.pipelines.addStage(key, {
      name: input.name,
      key: input.key,
      position: input.position,
      probability: input.probability,
      ...(input.kind ? { kind: input.kind } : {}),
      ...(input.requiredFields ? { requiredFields: input.requiredFields } : {}),
      ...(input.checklist ? { checklist: input.checklist } : {}),
      ...(input.stagnationDays !== undefined
        ? { stagnationDays: input.stagnationDays ?? null }
        : {}),
    });
    return { id };
  }

  @Patch('stages/:id')
  @HttpCode(204)
  @RequirePermission('pipeline.configure')
  async updateStage(
    @Param('id') id: string,
    @Body() body: unknown,
  ): Promise<void> {
    const changes = updateStageSchema.parse(body);
    await this.pipelines.updateStage(id as Uuid, {
      ...(changes.name !== undefined ? { name: changes.name } : {}),
      ...(changes.position !== undefined ? { position: changes.position } : {}),
      ...(changes.probability !== undefined
        ? { probability: changes.probability }
        : {}),
      ...(changes.requiredFields !== undefined
        ? { requiredFields: changes.requiredFields }
        : {}),
      ...(changes.checklist !== undefined ? { checklist: changes.checklist } : {}),
      ...(changes.stagnationDays !== undefined
        ? { stagnationDays: changes.stagnationDays ?? null }
        : {}),
    });
  }
}
