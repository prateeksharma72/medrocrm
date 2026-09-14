import { qs } from '../../../../shared-kernel/http/query-schemas.js';
import { Body, Controller, Get, HttpCode, Inject, Post } from '@nestjs/common';
import { TenantDb } from '../../../../shared-kernel/db/tenant-db.js';
import { AuditWriter } from '../../../../shared-kernel/audit/audit.writer.js';
import { ConflictError } from '../../../../shared-kernel/errors/problem.js';
import { newId } from '../../../../shared-kernel/ids/uuidv7.js';
import { RequirePermission } from '../../../identity/index.js';
import {
  assignmentRuleRequestSchema,
  createSourceRequestSchema,
  scoringRuleRequestSchema,
  simulateAssignmentRequestSchema,
} from '../../dto/lead.dto.js';
import { AssignmentService } from '../service/assignment.service.js';
import { ScoringService } from '../service/scoring.service.js';

/** NFR-04: the scoring preview's body, bounded. */
export const scorePreviewSchema = qs.object({
  fields: qs.record().optional(),
  engagementCounts: qs.numberRecord().optional(),
});

/**
 * Lead configuration: sources, scoring rules and assignment rules.
 *
 * All three are data an admin edits without a deployment (FR-02.3, FR-02.9,
 * FR-02.7), and every write is audited (FR-16.1). The simulator is here rather
 * than on `/leads` because it answers a question about the *rules*, not about
 * any lead.
 */
@Controller('admin/lead')
export class LeadRulesController {
  constructor(
    @Inject(TenantDb) private readonly db: TenantDb,
    @Inject(AssignmentService) private readonly assignment: AssignmentService,
    @Inject(ScoringService) private readonly scoring: ScoringService,
    @Inject(AuditWriter) private readonly audit: AuditWriter,
  ) {}

  // --- sources (FR-02.3) --------------------------------------------------

  /** The two-level taxonomy, parents with their children. */
  @Get('sources')
  @RequirePermission('lead.read')
  async listSources() {
    const result = await this.db.read('lead.sources', async ({ client }) =>
      client.query<{
        id: string;
        parent_id: string | null;
        key: string;
        name: string;
        active: boolean;
        is_system: boolean;
      }>(
        `SELECT id, parent_id, key, name, active, is_system
           FROM lead_source ORDER BY parent_id NULLS FIRST, name`,
      ),
    );

    const parents = result.rows.filter((row) => row.parent_id === null);
    return parents.map((parent) => ({
      id: parent.id,
      key: parent.key,
      name: parent.name,
      active: parent.active,
      isSystem: parent.is_system,
      subSources: result.rows
        .filter((row) => row.parent_id === parent.id)
        .map((child) => ({
          id: child.id,
          key: child.key,
          name: child.name,
          active: child.active,
          isSystem: child.is_system,
        })),
    }));
  }

  /**
   * Adds a source or sub-source (FR-02.3: "Admin can add sub-sources").
   *
   * One level deep only: a parent that itself has a parent is refused, because
   * "group by source and sub-source" stops being well-defined at three levels.
   */
  @Post('sources')
  @RequirePermission('field.configure')
  async createSource(@Body() body: unknown) {
    const input = createSourceRequestSchema.parse(body);

    return this.db.transaction('lead.createSource', async (tx) => {
      if (input.parentId) {
        const parent = await tx.client.query<{ parent_id: string | null }>(
          `SELECT parent_id FROM lead_source WHERE id = $1`,
          [input.parentId],
        );
        if (!parent.rows[0]) {
          throw new ConflictError('That parent source does not exist.');
        }
        if (parent.rows[0].parent_id !== null) {
          throw new ConflictError(
            'The source taxonomy is two levels; a sub-source cannot have children.',
          );
        }
      }

      const existing = await tx.client.query(
        `SELECT 1 FROM lead_source WHERE key = $1`,
        [input.key],
      );
      if ((existing.rowCount ?? 0) > 0) {
        throw new ConflictError(`A source with key "${input.key}" already exists.`);
      }

      const id = newId();
      await tx.client.query(
        `INSERT INTO lead_source (id, tenant_id, parent_id, key, name, created_by, updated_by)
         VALUES ($1, $2, $3, $4, $5, $6, $6)`,
        [
          id,
          tx.context.tenantId,
          input.parentId ?? null,
          input.key,
          input.name,
          tx.context.userId,
        ],
      );

      await this.audit.write(tx, {
        action: 'create',
        objectType: 'lead_source',
        objectId: id,
        after: { key: input.key, name: input.name, parentId: input.parentId ?? null },
      });

      return { id };
    });
  }

  // --- scoring rules (FR-02.9) -------------------------------------------

  @Get('scoring-rules')
  @RequirePermission('lead.read')
  async listScoringRules() {
    const result = await this.db.read('lead.scoringRules', async ({ client }) =>
      client.query(
        `SELECT id, bucket, key, label, condition, points, cap, position, active
           FROM scoring_rule ORDER BY bucket, position`,
      ),
    );
    return result.rows;
  }

  /** "Scoring rules editable by admin without deployment" (FR-02.9). */
  @Post('scoring-rules')
  @RequirePermission('field.configure')
  async createScoringRule(@Body() body: unknown) {
    const input = scoringRuleRequestSchema.parse(body);

    return this.db.transaction('lead.createScoringRule', async (tx) => {
      const id = newId();
      await tx.client.query(
        `INSERT INTO scoring_rule
           (id, tenant_id, bucket, key, label, condition, points, cap, position,
            created_at, updated_at, created_by, updated_by)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, now(), now(), $10, $10)
         ON CONFLICT (tenant_id, key) DO UPDATE
           SET label = EXCLUDED.label, condition = EXCLUDED.condition,
               points = EXCLUDED.points, cap = EXCLUDED.cap,
               position = EXCLUDED.position, updated_at = now(),
               updated_by = EXCLUDED.updated_by
         RETURNING id`,
        [
          id,
          tx.context.tenantId,
          input.bucket,
          input.key,
          input.label,
          JSON.stringify(input.condition),
          input.points,
          input.cap ?? null,
          input.position ?? 0,
          tx.context.userId,
        ],
      );

      await this.audit.write(tx, {
        action: 'create',
        objectType: 'scoring_rule',
        objectId: id,
        after: { key: input.key, bucket: input.bucket, points: input.points },
      });

      return { id };
    });
  }

  /**
   * A dry run of the scoring rules against sample values.
   *
   * Lets an admin see what a rule change would do before saving it — the same
   * reasoning as the assignment simulator, and the same code path as real
   * scoring, so the preview cannot drift from the result.
   */
  @Post('scoring-rules/preview')
  @HttpCode(200)
  @RequirePermission('lead.read')
  async previewScore(@Body() body: unknown) {
    const input = scorePreviewSchema.parse(body ?? {});

    return this.scoring.preview({
      leadId: 'preview',
      fields: input.fields ?? {},
      engagementCounts: input.engagementCounts ?? {},
    });
  }

  // --- assignment rules (FR-02.7, FR-08.2) -------------------------------

  @Get('assignment-rules')
  @RequirePermission('lead.read')
  async listAssignmentRules() {
    return this.assignment.activeRules();
  }

  @Post('assignment-rules')
  @RequirePermission('field.configure')
  async createAssignmentRule(@Body() body: unknown) {
    const input = assignmentRuleRequestSchema.parse(body);

    return this.db.transaction('lead.createAssignmentRule', async (tx) => {
      const id = newId();
      await tx.client.query(
        `INSERT INTO assignment_rule
           (id, tenant_id, name, position, business_line, territory_id, source_id,
            strategy, target_user_id, target_team_id, open_lead_cap,
            created_at, updated_at, created_by, updated_by)
         VALUES ($1, $2, $3, $4, $5::business_line, $6, $7, $8, $9, $10, $11,
                 now(), now(), $12, $12)`,
        [
          id,
          tx.context.tenantId,
          input.name,
          input.position,
          input.businessLine ?? null,
          input.territoryId ?? null,
          input.sourceId ?? null,
          input.strategy,
          input.targetUserId ?? null,
          input.targetTeamId ?? null,
          input.openLeadCap ?? null,
          tx.context.userId,
        ],
      );

      for (const [index, userId] of (input.targetUserIds ?? []).entries()) {
        await tx.client.query(
          `INSERT INTO assignment_rule_target (rule_id, user_id, tenant_id, position)
           VALUES ($1, $2, $3, $4) ON CONFLICT DO NOTHING`,
          [id, userId, tx.context.tenantId, index],
        );
      }

      await this.audit.write(tx, {
        action: 'create',
        objectType: 'assignment_rule',
        objectId: id,
        after: {
          name: input.name,
          position: input.position,
          strategy: input.strategy,
          openLeadCap: input.openLeadCap ?? null,
        },
      });

      return { id };
    });
  }

  /**
   * The simulator (FR-08.2: "simulator shows which rule a sample lead would
   * hit").
   *
   * Runs the real matcher against a sample. `consumeRoundRobin: false` is the
   * only difference from a real assignment — the counter is read, not
   * advanced, so running the simulator does not skew the live rotation.
   */
  @Post('assignment-rules/simulate')
  @HttpCode(200)
  @RequirePermission('lead.read')
  async simulate(@Body() body: unknown) {
    const input = simulateAssignmentRequestSchema.parse(body);

    const outcome = await this.assignment.decide(
      {
        businessLine: input.businessLine,
        territoryId: input.territoryId ?? null,
        sourceId: input.sourceId,
        subSourceId: input.subSourceId ?? null,
      },
      { consumeRoundRobin: false },
    );

    return {
      ruleId: outcome.ruleId,
      ruleName: outcome.ruleName,
      wouldAssignTo: outcome.ownerId,
      reason: outcome.reason,
      skippedAtCap: outcome.skippedAtCap,
    };
  }
}
