import { z } from 'zod';

/**
 * Report and dashboard filters (FR-09.1, FR-09.2): date, owner, pipeline,
 * territory, source, line of business.
 *
 * Defaults to the last 90 days. Capped at two years: the read models keep 13
 * months of activity and 24 of MRR, and a wider range would silently return
 * less than it asked for.
 */
const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

function daysAgo(days: number, from = new Date()): string {
  const date = new Date(from);
  date.setUTCDate(date.getUTCDate() - days);
  return date.toISOString().slice(0, 10);
}

export const reportFiltersSchema = z
  .object({
    from: isoDate.optional(),
    to: isoDate.optional(),
    ownerId: z.string().uuid().optional(),
    pipelineId: z.string().uuid().optional(),
    territoryId: z.string().uuid().optional(),
    sourceId: z.string().uuid().optional(),
    businessLine: z.enum(['services', 'medroworks', 'both']).optional(),
  })
  .transform((value) => {
    const to = value.to ?? new Date().toISOString().slice(0, 10);
    const from = value.from ?? daysAgo(89, new Date(`${to}T00:00:00Z`));
    return { ...value, from, to };
  })
  .refine((value) => value.from <= value.to, {
    message: '`from` must not be after `to`.',
    path: ['from'],
  })
  .refine(
    (value) =>
      (Date.parse(value.to) - Date.parse(value.from)) / 86_400_000 <= 731,
    { message: 'A report covers at most two years.', path: ['from'] },
  );
export type ReportFiltersInput = z.infer<typeof reportFiltersSchema>;

export const DASHBOARD_ROLES = ['founder', 'rep', 'csm'] as const;
export const dashboardRoleSchema = z.enum(DASHBOARD_ROLES);
export type DashboardRole = z.infer<typeof dashboardRoleSchema>;
