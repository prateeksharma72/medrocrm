import { z } from 'zod';

/**
 * Opportunity request contracts (FR-04, TAD 2.9).
 *
 * Shape only. The rules that make a stage move legal — required fields, the
 * exit checklist, the close evidence — need the stage definition and the deal's
 * current state, so they live in the service and come back as a list of what is
 * missing (FR-04.1: "rejected with the list of missing items").
 */
export const FORECAST_CATEGORIES = [
  'pipeline',
  'best_case',
  'commit',
  'omitted',
] as const;

export const createOpportunityRequestSchema = z.object({
  name: z.string().min(1).max(200),
  accountId: z.string().uuid(),
  primaryContactId: z.string().uuid().nullish(),
  pipelineKey: z.string().min(1).max(60),
  businessLine: z.enum(['services', 'medroworks', 'both']),
  ownerId: z.string().uuid().nullish(),
  ownerTeamId: z.string().uuid().nullish(),
  amount: z.number().nonnegative().optional(),
  currency: z.string().length(3).optional(),
  expectedClose: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullish(),
  dealType: z.enum(['new', 'renewal', 'expansion']).optional(),
  sourceId: z.string().uuid().nullish(),
  subscriptionId: z.string().uuid().nullish(),
  nextStep: z.string().max(500).nullish(),
  nextStepDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullish(),
  customFields: z.record(z.unknown()).optional(),
});
export type CreateOpportunityRequest = z.infer<
  typeof createOpportunityRequestSchema
>;

export const updateOpportunityRequestSchema = z.object({
  name: z.string().min(1).max(200).optional(),
  amount: z.number().nonnegative().optional(),
  currency: z.string().length(3).optional(),
  expectedClose: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullish(),
  ownerId: z.string().uuid().optional(),
  ownerTeamId: z.string().uuid().nullish(),
  primaryContactId: z.string().uuid().nullish(),
  /** FR-04.2: the owner may override the stage's default. */
  probability: z.number().int().min(0).max(100).optional(),
  forecastCategory: z.enum(FORECAST_CATEGORIES).optional(),
  nextStep: z.string().max(500).nullish(),
  nextStepDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullish(),
  competitorId: z.string().uuid().nullish(),
  competitor: z.string().max(200).nullish(),
  customFields: z.record(z.unknown()).optional(),
});
export type UpdateOpportunityRequest = z.infer<
  typeof updateOpportunityRequestSchema
>;

export const moveStageRequestSchema = z.object({
  stageKey: z.string().min(1).max(60),
  /**
   * The exit-checklist items the user has ticked. FR-04.1 makes the checklist a
   * gate, and a gate nobody confirms is decoration.
   */
  checklistConfirmed: z.array(z.string().max(200)).max(50).optional(),
  /** FR-04.5, on the way into a closed stage. */
  lossReasonId: z.string().uuid().nullish(),
  competitorId: z.string().uuid().nullish(),
  competitor: z.string().max(200).nullish(),
  poNumber: z.string().max(120).nullish(),
  signedDocumentId: z.string().uuid().nullish(),
});
export type MoveStageRequest = z.infer<typeof moveStageRequestSchema>;

export const lineItemRequestSchema = z.object({
  productId: z.string().uuid().nullish(),
  description: z.string().min(1).max(500),
  quantity: z.number().positive().max(1_000_000),
  unitRate: z.number().nonnegative(),
  discountPct: z.number().min(0).max(100).optional(),
  position: z.number().int().min(0).optional(),
});
export type LineItemRequest = z.infer<typeof lineItemRequestSchema>;

export const createQuotaRequestSchema = z
  .object({
    userId: z.string().uuid().nullish(),
    teamId: z.string().uuid().nullish(),
    pipelineId: z.string().uuid().nullish(),
    periodStart: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
    periodEnd: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
    targetAmountBase: z.number().positive(),
    metric: z.enum(['revenue', 'meetings']).optional(),
  })
  .refine((value) => Boolean(value.userId) !== Boolean(value.teamId), {
    message: 'A quota belongs to exactly one of userId or teamId.',
    path: ['userId'],
  });
export type CreateQuotaRequest = z.infer<typeof createQuotaRequestSchema>;

export const createProductRequestSchema = z.object({
  name: z.string().min(1).max(200),
  code: z.string().max(60).nullish(),
  unit: z.enum(['licence_month', 'day', 'hour', 'fixed']).optional(),
  rate: z.number().nonnegative(),
  currency: z.string().length(3).optional(),
  businessLine: z.enum(['services', 'medroworks', 'both']).nullish(),
});
export type CreateProductRequest = z.infer<typeof createProductRequestSchema>;

export const createCompetitorRequestSchema = z.object({
  name: z.string().min(1).max(200),
  website: z.string().max(500).nullish(),
  notes: z.string().max(2000).nullish(),
});
export type CreateCompetitorRequest = z.infer<
  typeof createCompetitorRequestSchema
>;
