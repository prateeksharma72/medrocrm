import { Injectable } from '@nestjs/common';
import { and, asc, eq, isNull } from 'drizzle-orm';
import { AuditWriter } from '../../../../shared-kernel/audit/audit.writer.js';
import { TenantDb } from '../../../../shared-kernel/db/tenant-db.js';
import {
  ConflictError,
  NotFoundError,
  ValidationError,
} from '../../../../shared-kernel/errors/problem.js';
import { newId, type Uuid } from '../../../../shared-kernel/ids/uuidv7.js';
import { pipeline, stage } from '../domain/pipeline.schema.js';

/**
 * Pipeline and stage configuration (FR-04.1, FR-16.1).
 *
 * "Admin adds a stage and it appears on the board immediately; a deal cannot
 * move past a stage until required fields and checklist are complete."
 *
 * Only the configuration half of the pipeline module. Opportunities arrive with
 * FR-04.2 and will use these definitions to validate stage moves — which is why
 * `requiredFields` and `checklist` are stored as data rather than encoded in
 * code: FR-04.1 requires an admin to change them without a deployment.
 */
export interface StageInput {
  readonly name: string;
  readonly key: string;
  readonly position: number;
  readonly probability: number;
  readonly kind?: 'open' | 'won' | 'lost';
  readonly requiredFields?: readonly string[];
  readonly checklist?: readonly string[];
  readonly stagnationDays?: number | null;
}

export interface PipelineWithStages {
  id: string;
  key: string;
  name: string;
  businessLine: string;
  position: number;
  active: boolean;
  stages: Array<{
    id: string;
    key: string;
    name: string;
    position: number;
    probability: number;
    kind: string;
    requiredFields: string[];
    checklist: unknown;
    stagnationDays: number | null;
  }>;
}

@Injectable()
export class PipelineConfigService {
  constructor(
    private readonly db: TenantDb,
    private readonly audit: AuditWriter,
  ) {}

  /** Every pipeline with its stages, board order. */
  async list(): Promise<PipelineWithStages[]> {
    return this.db.read('pipeline.list', async ({ db }) => {
      const pipelines = await db
        .select()
        .from(pipeline)
        .where(isNull(pipeline.deletedAt))
        .orderBy(asc(pipeline.position));

      const stages = await db
        .select()
        .from(stage)
        .where(isNull(stage.deletedAt))
        .orderBy(asc(stage.position));

      return pipelines.map((row) => ({
        id: row.id,
        key: row.key,
        name: row.name,
        businessLine: row.businessLine,
        position: row.position,
        active: row.active,
        stages: stages
          .filter((entry) => entry.pipelineId === row.id)
          .map((entry) => ({
            id: entry.id,
            key: entry.key,
            name: entry.name,
            position: entry.position,
            probability: entry.probability,
            kind: entry.kind,
            requiredFields: entry.requiredFields,
            checklist: entry.checklist,
            stagnationDays: entry.stagnationDays,
          })),
      }));
    });
  }

  async byKey(key: string): Promise<PipelineWithStages> {
    const all = await this.list();
    const found = all.find((entry) => entry.key === key);
    if (!found) throw new NotFoundError('Pipeline', key);
    return found;
  }

  /**
   * Adds a stage to a pipeline (FR-04.1).
   *
   * Appears on the board immediately because the board reads this table — there
   * is no cached pipeline definition to invalidate, which is the simplest way
   * to make "immediately" true.
   */
  async addStage(pipelineKey: string, input: StageInput): Promise<string> {
    if (input.probability < 0 || input.probability > 100) {
      throw new ValidationError([
        {
          field: 'probability',
          code: 'invalid_probability',
          detail: 'Probability is a percentage between 0 and 100.',
        },
      ]);
    }

    return this.db.transaction('pipeline.addStage', async (tx) => {
      const pipelines = await tx.db
        .select({ id: pipeline.id })
        .from(pipeline)
        .where(and(eq(pipeline.key, pipelineKey), isNull(pipeline.deletedAt)))
        .limit(1);

      const parent = pipelines[0];
      if (!parent) throw new NotFoundError('Pipeline', pipelineKey);

      const existing = await tx.db
        .select({ id: stage.id })
        .from(stage)
        .where(and(eq(stage.pipelineId, parent.id), eq(stage.key, input.key)))
        .limit(1);

      if (existing[0]) {
        throw new ConflictError(
          `Pipeline ${pipelineKey} already has a stage "${input.key}".`,
        );
      }

      const now = new Date();
      const id = newId();

      await tx.db.insert(stage).values({
        id,
        tenantId: tx.context.tenantId,
        pipelineId: parent.id,
        name: input.name,
        key: input.key,
        position: input.position,
        probability: input.probability,
        kind: input.kind ?? 'open',
        requiredFields: [...(input.requiredFields ?? [])],
        checklist: input.checklist ?? [],
        stagnationDays: input.stagnationDays ?? null,
        createdAt: now,
        updatedAt: now,
      });

      await this.audit.write(tx, {
        action: 'create',
        objectType: 'stage',
        objectId: id,
        after: {
          pipeline: pipelineKey,
          key: input.key,
          name: input.name,
          probability: input.probability,
        },
      });

      return id;
    });
  }

  /**
   * The exit criteria for a stage, for the move check FR-04.3 describes.
   *
   * Exposed so the opportunity service can list exactly what is missing when it
   * rejects a drag, rather than saying only that the move was refused.
   */
  async exitCriteriaOf(
    stageId: string,
  ): Promise<{ requiredFields: string[]; checklist: unknown }> {
    const rows = await this.db.read('pipeline.exitCriteria', async ({ db }) =>
      db
        .select({
          requiredFields: stage.requiredFields,
          checklist: stage.checklist,
        })
        .from(stage)
        .where(eq(stage.id, stageId))
        .limit(1),
    );

    const found = rows[0];
    if (!found) throw new NotFoundError('Stage', stageId);
    return found;
  }

  async updateStage(
    stageId: Uuid,
    changes: Partial<Pick<StageInput, 'name' | 'probability' | 'position' | 'requiredFields' | 'checklist' | 'stagnationDays'>>,
  ): Promise<void> {
    await this.db.transaction('pipeline.updateStage', async (tx) => {
      const rows = await tx.db
        .select()
        .from(stage)
        .where(eq(stage.id, stageId))
        .limit(1);

      const current = rows[0];
      if (!current) throw new NotFoundError('Stage', stageId);

      await tx.db
        .update(stage)
        .set({
          ...(changes.name !== undefined ? { name: changes.name } : {}),
          ...(changes.probability !== undefined
            ? { probability: changes.probability }
            : {}),
          ...(changes.position !== undefined ? { position: changes.position } : {}),
          ...(changes.requiredFields !== undefined
            ? { requiredFields: [...changes.requiredFields] }
            : {}),
          ...(changes.checklist !== undefined
            ? { checklist: changes.checklist }
            : {}),
          ...(changes.stagnationDays !== undefined
            ? { stagnationDays: changes.stagnationDays }
            : {}),
          updatedAt: new Date(),
        })
        .where(eq(stage.id, stageId));

      await this.audit.writeDiff(tx, {
        objectType: 'stage',
        objectId: stageId,
        before: {
          name: current.name,
          probability: current.probability,
          position: current.position,
        },
        after: {
          name: changes.name ?? current.name,
          probability: changes.probability ?? current.probability,
          position: changes.position ?? current.position,
        },
      });
    });
  }
}
