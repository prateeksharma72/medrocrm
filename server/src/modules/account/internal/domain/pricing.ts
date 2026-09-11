/**
 * MedroWorks subscription pricing (FR-03.5).
 *
 * Hard-coded constants, deliberately and temporarily. FR-07's price book
 * (`product`, already created by migration 0011) replaces this on Day 5; the
 * whole formula is in one function so that replacement is a call-site change,
 * not an archaeology exercise.
 *
 * The FRD gives three of the four numbers: ₹199 per employee per month, a
 * ₹4,999 floor, a founding-partner flat rate of ₹2,999, and "a volume break at
 * 150 employees". It does not say what the broken rate IS.
 * `VOLUME_BREAK_RATE` below is an assumption — flagged in
 * `docs/requirements-index.md` as an open question — and is the single line to
 * change when the answer arrives. It is deliberately a visible constant rather
 * than a percentage applied elsewhere, so nobody has to reverse-engineer it.
 */
export const PRICING = {
  /** Per employee per month, below the volume break. */
  BASE_RATE: 199,
  /** Per employee per month, at or above `VOLUME_BREAK_AT`. ASSUMPTION. */
  VOLUME_BREAK_RATE: 149,
  VOLUME_BREAK_AT: 150,
  /** Nobody pays less than this, regardless of headcount. */
  MINIMUM_MRR: 4999,
  /** Founding partners pay a flat rate that ignores every rule above. */
  FOUNDING_PARTNER_MRR: 2999,
  CURRENCY: 'INR',
} as const;

export interface MrrBreakdown {
  readonly mrr: number;
  readonly ratePerEmployee: number | null;
  /** Which rule decided the figure, so the panel can explain it. */
  readonly basis: 'founding_partner' | 'minimum' | 'volume_break' | 'standard';
}

/**
 * The MRR for an employee count.
 *
 * Order matters and is the order FR-03.5 states it: the founding-partner flat
 * rate wins outright, then the computed figure, then the floor. Applying the
 * floor before the break would charge a 40-person founding partner ₹4,999.
 */
export function computeMrr(
  employeeCount: number,
  foundingPartner: boolean,
): MrrBreakdown {
  if (foundingPartner) {
    return {
      mrr: PRICING.FOUNDING_PARTNER_MRR,
      ratePerEmployee: null,
      basis: 'founding_partner',
    };
  }

  const atBreak = employeeCount >= PRICING.VOLUME_BREAK_AT;
  const rate = atBreak ? PRICING.VOLUME_BREAK_RATE : PRICING.BASE_RATE;
  const computed = employeeCount * rate;

  if (computed < PRICING.MINIMUM_MRR) {
    return {
      mrr: PRICING.MINIMUM_MRR,
      ratePerEmployee: rate,
      basis: 'minimum',
    };
  }

  return {
    mrr: computed,
    ratePerEmployee: rate,
    basis: atBreak ? 'volume_break' : 'standard',
  };
}

/** FR-03.5: "renewal pipeline entry 90 days prior". */
export const RENEWAL_LEAD_DAYS = 90;

/** A subscription with no explicit renewal date runs for a year. */
export function defaultRenewalDate(startDate: string): string {
  const start = new Date(`${startDate}T00:00:00Z`);
  const renewal = new Date(start);
  renewal.setUTCFullYear(renewal.getUTCFullYear() + 1);
  return renewal.toISOString().slice(0, 10);
}
