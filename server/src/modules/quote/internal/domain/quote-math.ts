/**
 * Quote arithmetic (FR-07.1–07.4), as pure functions.
 *
 * Every number on a quote comes out of here: which price a line gets, what a
 * volume tier does to it, how line and quote discounts compose, how tax is
 * applied and split, and whether the result needs approval. Pure, because this
 * is the part of FR-07 where a wrong answer is a wrong invoice — and a unit test
 * that needs no database is what makes covering every boundary cheap.
 *
 * All money is handled in integer PAISE/FILS/CENTS internally and returned as
 * two-decimal numbers. Floating-point rupees drift: 0.1 + 0.2 is not 0.3, and a
 * quote whose lines do not add up to its total by one paisa is a quote a
 * customer's finance team rejects.
 */

// ---------------------------------------------------------------------------
// Money
// ---------------------------------------------------------------------------

/** Rupees → paise, rounding half away from zero. */
export function toMinor(amount: number): number {
  return Math.sign(amount) * Math.round(Math.abs(amount) * 100);
}

/** Paise → rupees, as a two-decimal number. */
export function toMajor(minor: number): number {
  return Math.round(minor) / 100;
}

// ---------------------------------------------------------------------------
// Price resolution
// ---------------------------------------------------------------------------

export interface PriceTier {
  readonly minQuantity: number;
  readonly amount: number;
}

export interface ResolvedPrice {
  /** The per-unit rate actually applied. */
  readonly unitRate: number;
  /** The rate before any tier, for showing the saving. */
  readonly listRate: number;
  readonly tierApplied: boolean;
}

/**
 * The unit rate for a quantity, with volume tiers.
 *
 * The highest tier whose threshold the quantity reaches wins. A tier applies
 * AT its threshold, not above it — FR-03.5's "break at 150" means 150 employees
 * get the broken rate, which is also what the Day 3 subscription tests pinned.
 */
export function resolveUnitRate(
  listRate: number,
  quantity: number,
  tiers: readonly PriceTier[],
): ResolvedPrice {
  const applicable = [...tiers]
    .filter((tier) => quantity >= tier.minQuantity)
    .sort((a, b) => b.minQuantity - a.minQuantity)[0];

  return applicable
    ? { unitRate: applicable.amount, listRate, tierApplied: true }
    : { unitRate: listRate, listRate, tierApplied: false };
}

// ---------------------------------------------------------------------------
// Plans (FR-03.5)
// ---------------------------------------------------------------------------

export interface PlanPriceInput {
  readonly employeeCount: number;
  readonly foundingPartner: boolean;
  /** Per-employee list rate for the standard plan. */
  readonly standardRate: number;
  readonly standardTiers: readonly PriceTier[];
  /** The standard plan's floor. */
  readonly minimum: number;
  /** The founding-partner plan's flat monthly amount. */
  readonly foundingFlat: number;
}

export interface PlanPriceResult {
  readonly mrr: number;
  readonly ratePerEmployee: number | null;
  readonly basis: 'founding_partner' | 'minimum' | 'volume_break' | 'standard';
}

/**
 * MedroWorks MRR from price-book rows.
 *
 * The same rule order the Day 3 constants encoded, now fed from the table:
 * founding partner wins outright, then the tiered per-employee figure, then the
 * floor. Applying the floor before the founding rate would charge a 10-person
 * founding partner ₹4,999 instead of ₹2,999.
 */
export function planPrice(input: PlanPriceInput): PlanPriceResult {
  if (input.foundingPartner) {
    return { mrr: input.foundingFlat, ratePerEmployee: null, basis: 'founding_partner' };
  }

  const { unitRate, tierApplied } = resolveUnitRate(
    input.standardRate,
    input.employeeCount,
    input.standardTiers,
  );

  const computed = toMajor(toMinor(unitRate) * input.employeeCount);

  if (computed < input.minimum) {
    return { mrr: input.minimum, ratePerEmployee: unitRate, basis: 'minimum' };
  }

  return {
    mrr: computed,
    ratePerEmployee: unitRate,
    basis: tierApplied ? 'volume_break' : 'standard',
  };
}

// ---------------------------------------------------------------------------
// Lines and totals (FR-07.2, FR-07.3)
// ---------------------------------------------------------------------------

export interface LineInput {
  readonly quantity: number;
  readonly unitRate: number;
  /** 0–100. */
  readonly discountPct: number;
  readonly taxable: boolean;
}

export interface TaxRuleInput {
  readonly ratePct: number;
  readonly split: boolean;
  readonly components: ReadonlyArray<{ name: string; rate: number }>;
}

export interface QuoteTotals {
  readonly lines: ReadonlyArray<{ lineTotal: number }>;
  readonly subtotal: number;
  readonly discountAmount: number;
  readonly netAmount: number;
  readonly taxAmount: number;
  readonly taxBreakdown: ReadonlyArray<{ name: string; rate: number; amount: number }>;
  readonly totalAmount: number;
}

/**
 * Every total on a quote.
 *
 * **The quote-level discount is spread across taxable and non-taxable lines in
 * proportion**, before tax. Taking it off the grand total after tax would
 * discount the tax — which the customer's finance team will spot, because the
 * GST on the invoice would no longer be 18% of anything on it.
 *
 * **Tax-inclusive display** (FR-07.2) does not change what is owed. When
 * `taxInclusive` is true the line rates already contain tax, so the tax is
 * extracted from the net rather than added to it. The total a customer pays for
 * the same rates therefore differs between the two modes, which is correct: a
 * rate card of "₹18,000 incl. GST" and one of "₹18,000 + GST" are different
 * prices.
 *
 * **A split tax is split by the rule's components**, and the halves are
 * computed from the net rather than by halving the tax, then any rounding paisa
 * is given to the last component. Otherwise CGST ₹0.005 + SGST ₹0.005 would
 * round to a total one paisa off its own breakdown.
 */
export function computeTotals(
  lines: readonly LineInput[],
  quoteDiscountPct: number,
  tax: TaxRuleInput | null,
  taxInclusive: boolean,
): QuoteTotals {
  const lineMinor = lines.map((line) => {
    const gross = toMinor(line.unitRate) * line.quantity;
    const discounted = gross * (1 - line.discountPct / 100);
    return { minor: Math.round(discounted), taxable: line.taxable };
  });

  const subtotalMinor = lineMinor.reduce((sum, line) => sum + line.minor, 0);
  const discountMinor = Math.round(subtotalMinor * (quoteDiscountPct / 100));
  const netMinor = subtotalMinor - discountMinor;

  // The taxable share of the net, with the quote discount apportioned.
  const taxableSubtotal = lineMinor
    .filter((line) => line.taxable)
    .reduce((sum, line) => sum + line.minor, 0);
  const taxableNetMinor =
    subtotalMinor === 0
      ? 0
      : Math.round(taxableSubtotal * (netMinor / subtotalMinor));

  let taxMinor = 0;
  const breakdown: Array<{ name: string; rate: number; amount: number }> = [];

  if (tax && tax.ratePct > 0) {
    taxMinor = taxInclusive
      ? // Extract: net already contains tax. tax = net × r / (100 + r).
        Math.round((taxableNetMinor * tax.ratePct) / (100 + tax.ratePct))
      : Math.round((taxableNetMinor * tax.ratePct) / 100);

    const components =
      tax.split && tax.components.length > 0
        ? tax.components
        : [{ name: tax.components[0]?.name ?? 'Tax', rate: tax.ratePct }];

    let allocated = 0;
    components.forEach((component, index) => {
      const share =
        index === components.length - 1
          ? taxMinor - allocated
          : Math.round(taxMinor * (component.rate / tax.ratePct));
      allocated += share;
      breakdown.push({ name: component.name, rate: component.rate, amount: toMajor(share) });
    });
  }

  const totalMinor = taxInclusive ? netMinor : netMinor + taxMinor;

  return {
    lines: lineMinor.map((line) => ({ lineTotal: toMajor(line.minor) })),
    subtotal: toMajor(subtotalMinor),
    discountAmount: toMajor(discountMinor),
    // Always before tax, in both modes — `quote.net_amount` is documented that way,
    // and an inclusive quote whose "net" already contained GST would report
    // revenue with the tax still in it.
    netAmount: toMajor(taxInclusive ? netMinor - taxMinor : netMinor),
    taxAmount: toMajor(taxMinor),
    taxBreakdown: breakdown,
    totalAmount: toMajor(totalMinor),
  };
}

// ---------------------------------------------------------------------------
// Approval (FR-07.4)
// ---------------------------------------------------------------------------

export interface ApprovalRuleInput {
  readonly id: string;
  readonly name: string;
  readonly businessLine: string | null;
  readonly maxDiscountPct: number | null;
  readonly amountBaseThreshold: number | null;
}

export interface ApprovalSubject {
  readonly businessLine: string;
  /** The larger of the quote discount and the largest line discount. */
  readonly effectiveDiscountPct: number;
  readonly totalAmountBase: number;
}

export interface ApprovalTrigger {
  readonly ruleId: string;
  readonly ruleName: string;
  readonly reason: 'discount' | 'amount';
  readonly limit: number;
  readonly actual: number;
}

/**
 * Which approval rules a quote trips — all of them, not the first.
 *
 * An approver deciding on a 20% discount should also see that the quote is
 * over ₹10L; reporting only the first trigger would have them approve a
 * discount without knowing the size of what they were discounting.
 *
 * The effective discount is the LARGER of the quote-level discount and the
 * largest line discount. Otherwise a rep avoids approval by putting 40% on one
 * line and 0% on the quote.
 */
export function approvalTriggers(
  subject: ApprovalSubject,
  rules: readonly ApprovalRuleInput[],
): ApprovalTrigger[] {
  const triggers: ApprovalTrigger[] = [];

  for (const rule of rules) {
    if (rule.businessLine && rule.businessLine !== subject.businessLine) continue;

    if (
      rule.maxDiscountPct !== null &&
      subject.effectiveDiscountPct > rule.maxDiscountPct
    ) {
      triggers.push({
        ruleId: rule.id,
        ruleName: rule.name,
        reason: 'discount',
        limit: rule.maxDiscountPct,
        actual: subject.effectiveDiscountPct,
      });
    }

    if (
      rule.amountBaseThreshold !== null &&
      subject.totalAmountBase > rule.amountBaseThreshold
    ) {
      triggers.push({
        ruleId: rule.id,
        ruleName: rule.name,
        reason: 'amount',
        limit: rule.amountBaseThreshold,
        actual: subject.totalAmountBase,
      });
    }
  }

  return triggers;
}

/** The discount an approval rule is measured against. */
export function effectiveDiscountPct(
  quoteDiscountPct: number,
  lines: ReadonlyArray<{ discountPct: number }>,
): number {
  return Math.max(quoteDiscountPct, ...lines.map((line) => line.discountPct), 0);
}

// ---------------------------------------------------------------------------
// Tax defaults (FR-07.2)
// ---------------------------------------------------------------------------

/**
 * The currency and tax country a quote defaults to, from the account's country.
 *
 * FR-07.2: "a quote for a UAE account defaults to AED with VAT". A US account
 * gets USD with no tax; anything else is quoted in INR with GST, because Medro
 * is an Indian company and that is the correct default for a customer whose
 * country is unknown.
 */
export function defaultsForCountry(country: string | null): {
  currency: 'INR' | 'AED' | 'USD';
  taxCountry: 'IN' | 'AE' | 'US';
} {
  switch ((country ?? '').toUpperCase()) {
    case 'AE':
      return { currency: 'AED', taxCountry: 'AE' };
    case 'US':
      return { currency: 'USD', taxCountry: 'US' };
    default:
      return { currency: 'INR', taxCountry: 'IN' };
  }
}
