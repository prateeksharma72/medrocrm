import { describe, expect, it } from 'vitest';
import {
  approvalTriggers,
  computeTotals,
  defaultsForCountry,
  effectiveDiscountPct,
  planPrice,
  resolveUnitRate,
  toMajor,
  toMinor,
} from './quote-math.js';

/**
 * FR-07.1–07.4 — the arithmetic behind every quote.
 *
 * The boundaries are the test. A tier that applies one unit late, a discount
 * that comes off after tax, a split GST that is a paisa off its own total —
 * each looks plausible and each is a rejected invoice.
 */
const GST = {
  ratePct: 18,
  split: true,
  components: [
    { name: 'CGST', rate: 9 },
    { name: 'SGST', rate: 9 },
  ],
};
const VAT = { ratePct: 5, split: false, components: [{ name: 'VAT', rate: 5 }] };

describe('money', () => {
  it('rounds to the paisa without floating-point drift', () => {
    expect(toMajor(toMinor(0.1) + toMinor(0.2))).toBe(0.3);
    expect(toMinor(19.995)).toBe(2000);
  });
});

describe('FR-07.1: price resolution', () => {
  const tiers = [{ minQuantity: 150, amount: 149 }];

  it('FR-07.1: below the tier the list rate applies', () => {
    expect(resolveUnitRate(199, 149, tiers)).toMatchObject({
      unitRate: 199,
      tierApplied: false,
    });
  });

  it('FR-07.1: the tier applies AT its threshold, not above it', () => {
    expect(resolveUnitRate(199, 150, tiers)).toMatchObject({
      unitRate: 149,
      tierApplied: true,
    });
  });

  it('FR-07.1: the highest tier reached wins when there are several', () => {
    const multi = [
      { minQuantity: 150, amount: 149 },
      { minQuantity: 500, amount: 129 },
    ];
    expect(resolveUnitRate(199, 600, multi).unitRate).toBe(129);
    expect(resolveUnitRate(199, 300, multi).unitRate).toBe(149);
  });
});

describe('FR-03.5: plan pricing from the price book', () => {
  const base = {
    standardRate: 199,
    standardTiers: [{ minQuantity: 150, amount: 149 }],
    minimum: 4999,
    foundingFlat: 2999,
  };

  it('FR-03.5: standard is employees × rate', () => {
    expect(planPrice({ ...base, employeeCount: 100, foundingPartner: false })).toEqual({
      mrr: 19900,
      ratePerEmployee: 199,
      basis: 'standard',
    });
  });

  it('FR-03.5: a small headcount is floored at the minimum', () => {
    expect(
      planPrice({ ...base, employeeCount: 10, foundingPartner: false }).basis,
    ).toBe('minimum');
  });

  it('FR-03.5: the tier comes from the table, not a constant', () => {
    const cheaper = { ...base, standardTiers: [{ minQuantity: 150, amount: 139 }] };
    expect(
      planPrice({ ...cheaper, employeeCount: 200, foundingPartner: false }).mrr,
    ).toBe(200 * 139);
  });

  it('FR-03.5: a founding partner pays the flat rate even below the floor', () => {
    expect(
      planPrice({ ...base, employeeCount: 10, foundingPartner: true }),
    ).toMatchObject({ mrr: 2999, basis: 'founding_partner' });
  });
});

describe('FR-07.2 / FR-07.3: totals', () => {
  it('FR-07.3: line discounts apply before the quote discount', () => {
    const totals = computeTotals(
      [{ quantity: 10, unitRate: 18000, discountPct: 10, taxable: true }],
      0,
      null,
      false,
    );
    expect(totals.lines[0]!.lineTotal).toBe(162000);
    expect(totals.subtotal).toBe(162000);
  });

  it('FR-07.3: the quote discount comes off before tax, not after', () => {
    const totals = computeTotals(
      [{ quantity: 1, unitRate: 100000, discountPct: 0, taxable: true }],
      10,
      GST,
      false,
    );

    expect(totals.netAmount).toBe(90000);
    // 18% of the DISCOUNTED net. Discounting after tax would make this 18000.
    expect(totals.taxAmount).toBe(16200);
    expect(totals.totalAmount).toBe(106200);
  });

  it('FR-07.2: India GST splits into CGST and SGST that sum to the tax exactly', () => {
    const totals = computeTotals(
      [{ quantity: 3, unitRate: 333.33, discountPct: 0, taxable: true }],
      0,
      GST,
      false,
    );

    expect(totals.taxBreakdown.map((row) => row.name)).toEqual(['CGST', 'SGST']);
    const sum = totals.taxBreakdown.reduce((acc, row) => acc + toMinor(row.amount), 0);
    expect(sum).toBe(toMinor(totals.taxAmount));
  });

  it('FR-07.2: UAE VAT is one 5% component', () => {
    const totals = computeTotals(
      [{ quantity: 1, unitRate: 10000, discountPct: 0, taxable: true }],
      0,
      VAT,
      false,
    );
    expect(totals.taxBreakdown).toEqual([{ name: 'VAT', rate: 5, amount: 500 }]);
    expect(totals.totalAmount).toBe(10500);
  });

  it('FR-07.2: no tax rule means no tax', () => {
    const totals = computeTotals(
      [{ quantity: 1, unitRate: 10000, discountPct: 0, taxable: true }],
      0,
      null,
      false,
    );
    expect(totals.taxAmount).toBe(0);
    expect(totals.totalAmount).toBe(10000);
  });

  it('FR-07.2: tax-inclusive extracts the tax instead of adding it', () => {
    const totals = computeTotals(
      [{ quantity: 1, unitRate: 11800, discountPct: 0, taxable: true }],
      0,
      GST,
      true,
    );

    // ₹11,800 incl. 18% GST is ₹10,000 + ₹1,800.
    expect(totals.taxAmount).toBe(1800);
    expect(totals.netAmount).toBe(10000);
    expect(totals.totalAmount).toBe(11800);
  });

  it('FR-07.2: a non-taxable line carries no tax, and the discount is apportioned', () => {
    const totals = computeTotals(
      [
        { quantity: 1, unitRate: 10000, discountPct: 0, taxable: true },
        { quantity: 1, unitRate: 10000, discountPct: 0, taxable: false },
      ],
      10,
      GST,
      false,
    );

    // Net 18,000; the taxable half is 9,000; 18% of that is 1,620.
    expect(totals.netAmount).toBe(18000);
    expect(totals.taxAmount).toBe(1620);
  });
});

describe('FR-07.4: approval', () => {
  const rules = [
    {
      id: 'discount',
      name: 'Discount above 15%',
      businessLine: null,
      maxDiscountPct: 15,
      amountBaseThreshold: null,
    },
    {
      id: 'amount',
      name: 'Services quote above ₹10L',
      businessLine: 'services',
      maxDiscountPct: null,
      amountBaseThreshold: 1_000_000,
    },
  ];

  it('FR-07.4: exactly 15% does not need approval; above it does', () => {
    expect(
      approvalTriggers(
        { businessLine: 'services', effectiveDiscountPct: 15, totalAmountBase: 1 },
        rules,
      ),
    ).toHaveLength(0);

    expect(
      approvalTriggers(
        { businessLine: 'services', effectiveDiscountPct: 15.01, totalAmountBase: 1 },
        rules,
      )[0],
    ).toMatchObject({ reason: 'discount', limit: 15 });
  });

  it('FR-07.4: a services quote over ₹10L needs approval', () => {
    expect(
      approvalTriggers(
        { businessLine: 'services', effectiveDiscountPct: 0, totalAmountBase: 1_000_001 },
        rules,
      )[0],
    ).toMatchObject({ reason: 'amount' });
  });

  it('FR-07.4: the ₹10L rule does not apply to MedroWorks', () => {
    expect(
      approvalTriggers(
        { businessLine: 'medroworks', effectiveDiscountPct: 0, totalAmountBase: 5_000_000 },
        rules,
      ),
    ).toHaveLength(0);
  });

  it('FR-07.4: every tripped rule is reported, not only the first', () => {
    expect(
      approvalTriggers(
        { businessLine: 'services', effectiveDiscountPct: 20, totalAmountBase: 2_000_000 },
        rules,
      ),
    ).toHaveLength(2);
  });

  it('FR-07.4: a large LINE discount counts even when the quote discount is zero', () => {
    // Otherwise 40% on one line and 0% on the quote walks around the rule.
    expect(effectiveDiscountPct(0, [{ discountPct: 0 }, { discountPct: 40 }])).toBe(40);
  });
});

describe('FR-07.2: country defaults', () => {
  it('FR-07.2: a UAE account defaults to AED with VAT', () => {
    expect(defaultsForCountry('AE')).toEqual({ currency: 'AED', taxCountry: 'AE' });
  });

  it('FR-07.2: a US account defaults to USD with no tax country of its own', () => {
    expect(defaultsForCountry('us')).toEqual({ currency: 'USD', taxCountry: 'US' });
  });

  it('FR-07.2: an unknown country is quoted in INR with GST', () => {
    expect(defaultsForCountry(null)).toEqual({ currency: 'INR', taxCountry: 'IN' });
  });
});
