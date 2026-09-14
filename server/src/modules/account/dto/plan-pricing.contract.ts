/**
 * The plan-pricing port (FR-03.5, FR-07.1).
 *
 * Until Day 5 the MedroWorks MRR formula read `PRICING` constants. The numbers
 * now live in the price book (`price`, `price_tier`), which `quote` owns — and
 * `account` may not read `quote`'s tables (ADR-03), while `quote` already
 * depends on `account` for a quote's billing country.
 *
 * So `account` declares what it needs and the composition root binds `quote`'s
 * implementation: the same inversion as `ACCOUNT_PANELS`. The dependency keeps
 * pointing one way.
 *
 * When nothing is bound — a test harness that builds `account` alone — the
 * subscription service falls back to the Day 3 constants rather than failing.
 * That fallback is a convenience for isolation, never a production path: the
 * composition root always binds the port.
 */
export interface PlanPrice {
  readonly mrr: number;
  readonly ratePerEmployee: number | null;
  readonly basis: 'founding_partner' | 'minimum' | 'volume_break' | 'standard';
  /** The price row it came from, so a stored MRR is explainable later. */
  readonly priceId: string | null;
}

export interface PlanPricing {
  priceFor(input: {
    employeeCount: number;
    foundingPartner: boolean;
    currency?: string;
    on?: string;
  }): Promise<PlanPrice>;
}

export const PLAN_PRICING = Symbol.for('medro.account.planPricing');
