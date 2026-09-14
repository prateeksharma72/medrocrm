import { z } from 'zod';

/**
 * Quote contracts (FR-07.1–07.5, TAD 2.9).
 *
 * Shape only. Whether a product has a price in the requested currency, whether
 * a quote may still be edited, and whether a discount needs approval all need
 * the database, so they live in the services.
 */
const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

export const QUOTE_CURRENCIES = ['INR', 'AED', 'USD'] as const;

export const quoteLineSchema = z
  .object({
    productId: z.string().uuid().nullish(),
    description: z.string().max(500).nullish(),
    quantity: z.number().positive().max(1_000_000),
    /** Only for a line with no product — a product's rate comes from the price book. */
    unitRate: z.number().nonnegative().nullish(),
    discountPct: z.number().min(0).max(100).optional(),
    taxable: z.boolean().optional(),
  })
  .refine(
    (line) =>
      Boolean(line.productId) ||
      (Boolean(line.description) && line.unitRate !== null && line.unitRate !== undefined),
    {
      message: 'A line needs a product, or a description and a rate.',
      path: ['productId'],
    },
  );

export const milestoneSchema = z.object({
  name: z.string().min(1).max(200),
  percent: z.number().positive().max(100),
  due: isoDate.nullish(),
});

const quoteFields = z.object({
  contactId: z.string().uuid().nullish(),
  currency: z.enum(QUOTE_CURRENCIES).optional(),
  taxInclusive: z.boolean().optional(),
  discountPct: z.number().min(0).max(100).optional(),
  validUntil: isoDate.nullish(),
  paymentTerms: z.string().max(500).nullish(),
  milestones: z.array(milestoneSchema).max(20).optional(),
  notes: z.string().max(10_000).nullish(),
  terms: z.string().max(20_000).nullish(),
});

/**
 * Milestones must account for the whole amount. A schedule adding to 90% leaves
 * a tenth of the deal with no due date, which is a collections problem that
 * surfaces months after the quote was signed.
 */
const milestonesAddUp = (value: { milestones?: Array<{ percent: number }> | undefined }) =>
  !value.milestones ||
  value.milestones.length === 0 ||
  Math.abs(value.milestones.reduce((sum, m) => sum + m.percent, 0) - 100) < 0.001;

export const createQuoteRequestSchema = quoteFields
  .extend({
    opportunityId: z.string().uuid(),
    lines: z.array(quoteLineSchema).min(1).max(100),
  })
  .refine(milestonesAddUp, {
    message: 'Milestones must add up to 100%.',
    path: ['milestones'],
  });
export type CreateQuoteRequest = z.infer<typeof createQuoteRequestSchema>;

export const updateQuoteRequestSchema = quoteFields
  .extend({ lines: z.array(quoteLineSchema).min(1).max(100).optional() })
  .refine(milestonesAddUp, {
    message: 'Milestones must add up to 100%.',
    path: ['milestones'],
  });
export type UpdateQuoteRequest = z.infer<typeof updateQuoteRequestSchema>;

export const decideApprovalRequestSchema = z
  .object({
    decision: z.enum(['approve', 'reject']),
    comment: z.string().max(2000).nullish(),
  })
  .refine(
    (value) => value.decision === 'approve' || Boolean(value.comment?.trim()),
    {
      // FR-07.4: a rejection the requester cannot act on is just a delay.
      message: 'A rejection needs a comment saying what to change.',
      path: ['comment'],
    },
  );
export type DecideApprovalRequest = z.infer<typeof decideApprovalRequestSchema>;

export const renderProposalRequestSchema = z.object({
  templateKey: z.string().min(1).max(60).default('services_sow'),
});
