import { describe, expect, it } from 'vitest';
import {
  IllegalTransitionError,
  ValidationError,
} from '../../../../shared-kernel/errors/problem.js';
import {
  allowedTransitionsFrom,
  assertTransition,
  isOpen,
  OPEN_LEAD_STATUSES,
} from './lead-status.js';

/**
 * FR-02.6 — the lead status lifecycle.
 *
 * "New → Contacted → Working → Qualified → Converted; plus Unqualified (with
 * reason) and Nurture (with revisit date). Illegal transitions (e.g. New →
 * Converted) are blocked; Unqualified requires a reason picklist; Nurture
 * requires a date."
 */
const BANT = {
  budget: '₹20 lakh',
  authority: 'VP Engineering',
  need: 'Replacing greytHR',
  timeline: 'Q3',
};

describe('lead status machine', () => {
  it('FR-02.6: allows the forward path one step at a time', () => {
    expect(() => assertTransition({ from: 'new', to: 'contacted' })).not.toThrow();
    expect(() => assertTransition({ from: 'contacted', to: 'working' })).not.toThrow();
    expect(() =>
      assertTransition({ from: 'working', to: 'qualified', qualification: BANT }),
    ).not.toThrow();
    expect(() => assertTransition({ from: 'qualified', to: 'converted' })).not.toThrow();
  });

  it('FR-02.6: blocks New → Converted, the FRD example of an illegal move', () => {
    expect(() => assertTransition({ from: 'new', to: 'converted' })).toThrow(
      IllegalTransitionError,
    );
  });

  it('FR-02.6: blocks skipping from New straight to Qualified', () => {
    expect(() =>
      assertTransition({ from: 'new', to: 'qualified', qualification: BANT }),
    ).toThrow(IllegalTransitionError);
  });

  it('FR-02.6: Converted is terminal', () => {
    // A converted lead owns a contact, an account and an opportunity; moving it
    // back would orphan them and double-count the funnel.
    expect(allowedTransitionsFrom('converted')).toEqual([]);
    expect(() => assertTransition({ from: 'converted', to: 'working' })).toThrow(
      IllegalTransitionError,
    );
  });

  it('FR-02.6: Unqualified requires a reason', () => {
    expect(() => assertTransition({ from: 'working', to: 'unqualified' })).toThrow(
      ValidationError,
    );

    expect(() =>
      assertTransition({
        from: 'working',
        to: 'unqualified',
        unqualifiedReasonId: '01900000-0006-7000-8000-000000000001',
      }),
    ).not.toThrow();
  });

  it('FR-02.6: Nurture requires a revisit date', () => {
    expect(() => assertTransition({ from: 'new', to: 'nurture' })).toThrow(
      ValidationError,
    );

    expect(() =>
      assertTransition({ from: 'new', to: 'nurture', nurtureUntil: '2026-12-01' }),
    ).not.toThrow();
  });

  it('FR-02.6: a malformed revisit date is refused', () => {
    expect(() =>
      assertTransition({ from: 'new', to: 'nurture', nurtureUntil: 'next quarter' }),
    ).toThrow(ValidationError);
  });

  it('FR-02.6: a nurtured lead can reopen as New', () => {
    // The scheduled reopen lands here; if this edge were missing the job would
    // fail every night.
    expect(() => assertTransition({ from: 'nurture', to: 'new' })).not.toThrow();
  });

  it('FR-02.6: Unqualified and Nurture are reachable from any live status', () => {
    for (const from of ['new', 'contacted', 'working', 'qualified'] as const) {
      expect(allowedTransitionsFrom(from)).toContain('unqualified');
      expect(allowedTransitionsFrom(from)).toContain('nurture');
    }
  });

  it('FR-02.12: moving to Qualified requires all four BANT fields', () => {
    for (const missing of ['budget', 'authority', 'need', 'timeline'] as const) {
      const qualification = { ...BANT, [missing]: null };
      expect(() =>
        assertTransition({ from: 'working', to: 'qualified', qualification }),
      ).toThrow(ValidationError);
    }
  });

  it('FR-02.12: whitespace does not count as a completed BANT field', () => {
    expect(() =>
      assertTransition({
        from: 'working',
        to: 'qualified',
        qualification: { ...BANT, budget: '   ' },
      }),
    ).toThrow(ValidationError);
  });

  it('FR-02.12: the error names every missing BANT field at once', () => {
    // One pass through the form rather than four.
    try {
      assertTransition({
        from: 'working',
        to: 'qualified',
        qualification: { budget: null, authority: null, need: null, timeline: null },
      });
      expect.unreachable('should have thrown');
    } catch (error) {
      const fields = (error as ValidationError).fieldErrors ?? [];
      expect(fields.map((entry) => entry.field).sort()).toEqual([
        'authority',
        'budget',
        'need',
        'timeline',
      ]);
    }
  });

  it('FR-02.6: a no-op transition is allowed, so a redelivered event is safe', () => {
    // Delivery is at-least-once (ADR-03); refusing this would make a retry of a
    // status change fail.
    expect(() => assertTransition({ from: 'working', to: 'working' })).not.toThrow();
  });

  it('FR-02.7: only the live statuses count towards a rep load cap', () => {
    expect(OPEN_LEAD_STATUSES).toEqual(['new', 'contacted', 'working', 'qualified']);
    expect(isOpen('converted')).toBe(false);
    expect(isOpen('unqualified')).toBe(false);
    expect(isOpen('nurture')).toBe(false);
  });
});
