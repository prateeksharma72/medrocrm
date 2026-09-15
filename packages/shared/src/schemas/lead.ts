import { z } from 'zod';

/**
 * Lead request schemas (FR-02) — one definition, validated by the server and
 * used by the SPA's forms, so the two cannot disagree about what is valid.
 */

export const businessLineSchema = z.enum(['services', 'medroworks', 'both']);
export type BusinessLineValue = z.infer<typeof businessLineSchema>;

/** FR-02.1 create. The "name or company" and "one channel" rules live in the service, which reports every failure at once. */
export const createLeadRequestSchema = z.object({
  firstName: z.string().max(120).nullish(),
  lastName: z.string().max(120).nullish(),
  company: z.string().max(200).nullish(),
  emails: z.array(z.string().max(320)).max(10).optional(),
  phones: z.array(z.string().max(40)).max(10).optional(),
  linkedinUrl: z.string().max(500).nullish(),
  website: z.string().max(500).nullish(),
  sourceId: z.string().uuid(),
  subSourceId: z.string().uuid().nullish(),
  campaign: z.string().max(200).nullish(),
  businessLine: businessLineSchema,
  serviceInterest: z.array(z.string().max(60)).max(20).optional(),
  territoryId: z.string().uuid().nullish(),
  customFields: z.record(z.unknown()).optional(),
  tagIds: z.array(z.string().uuid()).max(25).optional(),
  createAnyway: z.boolean().optional(),
});
export type CreateLeadRequest = z.infer<typeof createLeadRequestSchema>;

/** FR-02.4 while typing: the identity fields dedupe compares, nothing else. */
export const duplicateCheckRequestSchema = z.object({
  firstName: z.string().max(120).nullish(),
  lastName: z.string().max(120).nullish(),
  company: z.string().max(200).nullish(),
  emails: z.array(z.string().max(320)).max(10).optional(),
  phones: z.array(z.string().max(40)).max(10).optional(),
  website: z.string().max(500).nullish(),
});
export type DuplicateCheckRequest = z.infer<typeof duplicateCheckRequestSchema>;

/**
 * FR-02.1 inline edit: the plain identity fields only. Owner, status, score and
 * qualification each have a route with rules of their own.
 */
export const updateLeadRequestSchema = z
  .object({
    firstName: z.string().trim().max(120).nullable(),
    lastName: z.string().trim().max(120).nullable(),
    company: z.string().trim().max(200).nullable(),
    website: z.string().trim().max(500).nullable(),
    linkedinUrl: z.string().trim().max(500).nullable(),
    campaign: z.string().trim().max(200).nullable(),
  })
  .partial()
  .strict()
  .refine((value) => Object.keys(value).length > 0, { message: 'Nothing to update.' });
export type UpdateLeadRequest = z.infer<typeof updateLeadRequestSchema>;

/** FR-02.12 qualification panel. */
export const qualificationRequestSchema = z.object({
  budget: z.string().max(500).nullish(),
  authority: z.string().max(500).nullish(),
  need: z.string().max(2000).nullish(),
  timeline: z.string().max(500).nullish(),
  icpChecklist: z.record(z.unknown()).optional(),
  painPoints: z.string().max(4000).nullish(),
  currentTool: z.string().max(120).nullish(),
  techStack: z.array(z.string().max(60)).max(40).optional(),
  decisionDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullish(),
  competitor: z.string().max(200).nullish(),
});
export type QualificationRequest = z.infer<typeof qualificationRequestSchema>;

/** FR-02.13 convert. */
export const convertLeadRequestSchema = z.object({
  pipelineKey: z.string().min(1).max(60),
  accountId: z.string().uuid().nullish(),
  opportunityName: z.string().max(200).nullish(),
  amount: z.number().nonnegative().optional(),
  currency: z.string().length(3).optional(),
  expectedClose: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullish(),
});
export type ConvertLeadRequest = z.infer<typeof convertLeadRequestSchema>;
