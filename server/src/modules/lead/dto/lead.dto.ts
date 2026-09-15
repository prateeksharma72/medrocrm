import { z } from 'zod';
import { LEAD_STATUSES } from './lead-status.contract.js';

/** One definition, two consumers: the SPA's forms validate with these same schemas. */
export {
  convertLeadRequestSchema,
  createLeadRequestSchema,
  duplicateCheckRequestSchema,
  qualificationRequestSchema,
  updateLeadRequestSchema,
  type ConvertLeadRequest,
  type CreateLeadRequest,
  type QualificationRequest,
  type UpdateLeadRequest,
} from '@medro/shared';

/**
 * Lead request contracts (TAD 2.9).
 *
 * Zod, validated on the server and destined for `packages/shared` so the SPA's
 * forms use the same objects — one definition, two consumers.
 */
const businessLine = z.enum(['services', 'medroworks', 'both']);

export const changeStatusRequestSchema = z.object({
  status: z.enum(LEAD_STATUSES),
  unqualifiedReasonId: z.string().uuid().nullish(),
  nurtureUntil: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullish(),
});
export type ChangeStatusRequest = z.infer<typeof changeStatusRequestSchema>;

export const mergeLeadsRequestSchema = z.object({
  losingId: z.string().uuid(),
  /**
   * Field-by-field survivorship (FR-02.5). Absent fields keep the survivor's
   * value, which is the safe default — a merge must never silently overwrite
   * the record the user chose to keep.
   */
  fieldChoices: z.record(z.enum(['survivor', 'losing'])).optional(),
});
export type MergeLeadsRequest = z.infer<typeof mergeLeadsRequestSchema>;

export const reassignRequestSchema = z.object({
  ownerId: z.string().uuid(),
});

export const bulkRequestSchema = z.object({
  action: z.enum(['assign', 'status', 'tag', 'delete']),
  leadIds: z.array(z.string().uuid()).min(1).max(5000),
  ownerId: z.string().uuid().optional(),
  status: z.enum(LEAD_STATUSES).optional(),
  tagId: z.string().uuid().optional(),
  unqualifiedReasonId: z.string().uuid().optional(),
  nurtureUntil: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
});
export type BulkRequestBody = z.infer<typeof bulkRequestSchema>;

export const saveViewRequestSchema = z.object({
  key: z.string().regex(/^[a-z][a-z0-9_]{0,62}$/),
  name: z.string().min(1).max(120),
  filter: z.string().max(2000).nullish(),
  sort: z.string().max(120).nullish(),
});

export const createTagRequestSchema = z.object({
  name: z.string().min(1).max(60),
  colour: z.string().max(20).nullish(),
});

/** The simulator's input (FR-08.2). A sample lead, not a real one. */
export const simulateAssignmentRequestSchema = z.object({
  businessLine,
  territoryId: z.string().uuid().nullish(),
  sourceId: z.string().uuid(),
  subSourceId: z.string().uuid().nullish(),
});

export const createWebFormRequestSchema = z.object({
  name: z.string().min(1).max(120),
  key: z.string().regex(/^[a-z][a-z0-9_-]{0,62}$/),
  sourceId: z.string().uuid(),
  subSourceId: z.string().uuid().nullish(),
  businessLine,
  ownerId: z.string().uuid().nullish(),
  honeypotField: z.string().max(60).optional(),
});

export const createSourceRequestSchema = z.object({
  /** NULL creates a top-level source; set creates a sub-source (FR-02.3). */
  parentId: z.string().uuid().nullish(),
  key: z.string().regex(/^[a-z][a-z0-9_]{0,62}$/),
  name: z.string().min(1).max(120),
});

export const scoringRuleRequestSchema = z.object({
  bucket: z.enum(['icp', 'engagement']),
  key: z.string().regex(/^[a-z][a-z0-9_]{0,62}$/),
  label: z.string().min(1).max(200),
  condition: z.record(z.unknown()),
  points: z.number().int().min(-100).max(100),
  cap: z.number().int().min(-100).max(100).nullish(),
  position: z.number().int().min(0).max(999).optional(),
});

export const assignmentRuleRequestSchema = z.object({
  name: z.string().min(1).max(200),
  position: z.number().int().min(0).max(999),
  businessLine: businessLine.nullish(),
  territoryId: z.string().uuid().nullish(),
  sourceId: z.string().uuid().nullish(),
  strategy: z.enum(['round_robin', 'fixed_user', 'fixed_team']),
  targetUserId: z.string().uuid().nullish(),
  targetTeamId: z.string().uuid().nullish(),
  openLeadCap: z.number().int().min(1).max(10_000).nullish(),
  targetUserIds: z.array(z.string().uuid()).max(100).optional(),
});

/** The public webhook body (FR-02.2). Deliberately permissive. */
export const inboundLeadRequestSchema = z
  .object({
    externalId: z.string().max(200).optional(),
  })
  // A form builder sends whatever fields it was configured with, and refusing
  // an unknown one would break a form whenever someone added a question. The
  // fields we understand are mapped; the rest is kept in `raw_payload`.
  .passthrough();
