import { z } from 'zod';

/** FR-12.2 import plan and FR-12.3 export request. */

/** The lead fields an import can map a column onto. */
export const LEAD_IMPORT_FIELDS = [
  'firstName',
  'lastName',
  'company',
  'email',
  'secondaryEmail',
  'phone',
  'secondaryPhone',
  'linkedinUrl',
  'website',
  'campaign',
  'businessLine',
  'subSource',
  'territory',
  'serviceInterest',
] as const;

/** What can be exported: four record types, or one of the FR-09.2 reports. */
export const EXPORT_OBJECTS = ['lead', 'contact', 'account', 'opportunity', 'report'] as const;

const mapping = z
  .record(z.string().max(200))
  .refine((value) => Object.keys(value).every((key) => (LEAD_IMPORT_FIELDS as readonly string[]).includes(key)), {
    message: `Mapping keys must be one of: ${LEAD_IMPORT_FIELDS.join(', ')}.`,
  });

export const importPlanSchema = z.object({
  mapping,
  defaults: z.object({
    sourceId: z.string().uuid(),
    businessLine: z.enum(['services', 'medroworks', 'both']),
  }),
  dedupeStrategy: z.enum(['skip', 'update', 'merge']).default('skip'),
  saveMappingAs: z.string().trim().min(1).max(80).optional(),
});
export type ImportPlanRequest = z.infer<typeof importPlanSchema>;

export const exportRequestSchema = z
  .object({
    object: z.enum(EXPORT_OBJECTS),
    columns: z.array(z.string().max(60)).max(50).optional(),
    reportKey: z.string().max(60).optional(),
    filter: z
      .object({
        ownerId: z.string().uuid().optional(),
        status: z.string().max(40).optional(),
        createdFrom: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
        createdTo: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
        from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
        to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
        pipelineId: z.string().uuid().optional(),
        territoryId: z.string().uuid().optional(),
        sourceId: z.string().uuid().optional(),
        businessLine: z.enum(['services', 'medroworks', 'both']).optional(),
      })
      .strict()
      .optional(),
  })
  .refine((value) => value.object !== 'report' || Boolean(value.reportKey), {
    message: 'A report export names its report.',
    path: ['reportKey'],
  });
export type ExportRequestBody = z.infer<typeof exportRequestSchema>;
