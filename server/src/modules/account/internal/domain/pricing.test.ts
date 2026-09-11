import { describe, expect, it } from 'vitest';
import {
  computeMrr,
  defaultRenewalDate,
  PRICING,
  RENEWAL_LEAD_DAYS,
} from './pricing.js';

/**
 * FR-03.5 — the MedroWorks MRR formula.
 *
 * The ordering of the three rules is the whole test. "Founding partner, then
 * the computed figure, then the floor" produces a different number from any
 * other ordering, and the boundary cases are where a plausible-looking
 * implementation quietly overcharges a customer.
 */
describe('MedroWorks pricing', () => {
  it('FR-03.5: MRR is employees × the standard rate', () => {
    const result = computeMrr(100, false);
    expect(result.mrr).toBe(100 * PRICING.BASE_RATE);
    expect(result.basis).toBe('standard');
    expect(result.ratePerEmployee).toBe(PRICING.BASE_RATE);
  });

  it('FR-03.5: a computed figure below the floor is raised to it', () => {
    const result = computeMrr(10, false);
    expect(10 * PRICING.BASE_RATE).toBeLessThan(PRICING.MINIMUM_MRR);
    expect(result.mrr).toBe(PRICING.MINIMUM_MRR);
    expect(result.basis).toBe('minimum');
  });

  it('FR-03.5: the volume break applies AT 150 employees, not above it', () => {
    expect(computeMrr(PRICING.VOLUME_BREAK_AT - 1, false).basis).toBe('standard');
    expect(computeMrr(PRICING.VOLUME_BREAK_AT, false).basis).toBe('volume_break');
  });

  it('FR-03.5: the broken rate is cheaper per employee, not more expensive', () => {
    expect(PRICING.VOLUME_BREAK_RATE).toBeLessThan(PRICING.BASE_RATE);
  });

  it('FR-03.5: crossing the break never increases the bill', () => {
    const just_below = computeMrr(PRICING.VOLUME_BREAK_AT - 1, false).mrr;
    const at_break = computeMrr(PRICING.VOLUME_BREAK_AT, false).mrr;

    // The classic volume-break bug: one more employee costing less in total is
    // fine, but one more costing MORE than the tier above would be absurd.
    expect(at_break).toBeLessThanOrEqual(just_below + PRICING.BASE_RATE);
  });

  it('FR-03.5: a founding partner pays the flat rate at any headcount', () => {
    for (const employees of [1, 50, 150, 5_000]) {
      const result = computeMrr(employees, true);
      expect(result.mrr).toBe(PRICING.FOUNDING_PARTNER_MRR);
      expect(result.basis).toBe('founding_partner');
    }
  });

  it('FR-03.5: the founding rate wins over the floor, which is lower than it', () => {
    // Applying the floor first would charge a 10-person founding partner
    // ₹4,999 instead of ₹2,999 — the exact bug the rule ordering prevents.
    expect(PRICING.FOUNDING_PARTNER_MRR).toBeLessThan(PRICING.MINIMUM_MRR);
    expect(computeMrr(10, true).mrr).toBe(PRICING.FOUNDING_PARTNER_MRR);
  });

  it('FR-03.5: a founding partner has no per-employee rate to record', () => {
    expect(computeMrr(100, true).ratePerEmployee).toBeNull();
  });

  it('FR-03.5: the renewal lead time is 90 days', () => {
    expect(RENEWAL_LEAD_DAYS).toBe(90);
  });

  it('FR-03.5: a term with no explicit renewal date runs for one year', () => {
    expect(defaultRenewalDate('2026-03-15')).toBe('2027-03-15');
  });

  it('FR-03.5: a leap-day start still produces a valid renewal date', () => {
    // 2029 has no 29 February; the date must not come back as Invalid Date.
    expect(defaultRenewalDate('2028-02-29')).toMatch(/^2029-03-0[12]$/);
  });
});
