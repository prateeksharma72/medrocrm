/**
 * The lead status vocabulary (FR-02.6).
 *
 * In `dto/` rather than `internal/domain/` because it is genuinely part of the
 * module's contract: the API accepts these values, the SPA renders them, and
 * `packages/shared` will re-export them so both sides share one definition.
 *
 * The direction of the dependency matters and the boundary rule enforces it —
 * `internal/domain/lead-status.ts` imports this to build the transition table,
 * never the other way round. A contract that imported the domain would drag
 * the implementation into every consumer of the type.
 */
export const LEAD_STATUSES = [
  'new',
  'contacted',
  'working',
  'qualified',
  'converted',
  'unqualified',
  'nurture',
] as const;

export type LeadStatus = (typeof LEAD_STATUSES)[number];
