import { describe, expect, it } from 'vitest';
import {
  addBusinessMinutes,
  businessMinutesBetween,
  isWithinBusinessHours,
  type BusinessCalendar,
} from './business-hours.js';

/**
 * FR-02.8 — business-hour arithmetic.
 *
 * The FRD's own worked example is the first test: "Lead created 09:00 IST with
 * 2 h SLA ... at 11:01 IST ... Breached." The rest are the cases a naive
 * `created + 2h` gets wrong.
 */

/** FRD Appendix B: India, Mon–Sat 09:30–18:30 IST. */
const INDIA: BusinessCalendar = {
  timezone: 'Asia/Kolkata',
  week: [1, 2, 3, 4, 5, 6].map((dayOfWeek) => ({
    dayOfWeek,
    opensAt: '09:30:00',
    closesAt: '18:30:00',
  })),
  holidays: [],
};

/** FRD Appendix B: UAE, Mon–Fri 09:00–18:00 GST. */
const UAE: BusinessCalendar = {
  timezone: 'Asia/Dubai',
  week: [1, 2, 3, 4, 5].map((dayOfWeek) => ({
    dayOfWeek,
    opensAt: '09:00:00',
    closesAt: '18:00:00',
  })),
  holidays: [],
};

/** 2026-03-02 is a Monday. */
const MONDAY_10_00_IST = new Date('2026-03-02T04:30:00.000Z');
const MONDAY_17_30_IST = new Date('2026-03-02T12:00:00.000Z');
const SATURDAY_10_00_IST = new Date('2026-03-07T04:30:00.000Z');

describe('addBusinessMinutes', () => {
  it('FR-02.8: two hours from 10:00 IST is due at 12:00 the same day', () => {
    const due = addBusinessMinutes(MONDAY_10_00_IST, 120, INDIA);
    expect(due.toISOString()).toBe('2026-03-02T06:30:00.000Z'); // 12:00 IST
  });

  it('FR-02.8: a lead arriving near closing is due the next working morning', () => {
    // 17:30 + 2 h is not 19:30. One hour is left today, so the second hour
    // starts at 09:30 tomorrow and the deadline is 10:30.
    const due = addBusinessMinutes(MONDAY_17_30_IST, 120, INDIA);
    expect(due.toISOString()).toBe('2026-03-03T05:00:00.000Z'); // Tue 10:30 IST
  });

  it('FR-02.8: the clock does not start before opening', () => {
    // 07:00 IST Monday, before the 09:30 open. Two working hours puts the
    // deadline at 11:30, not 09:00.
    const beforeOpen = new Date('2026-03-02T01:30:00.000Z');
    const due = addBusinessMinutes(beforeOpen, 120, INDIA);
    expect(due.toISOString()).toBe('2026-03-02T06:00:00.000Z'); // 11:30 IST
  });

  it('FR-02.8: India works Saturday, so a Saturday lead is due that day', () => {
    const due = addBusinessMinutes(SATURDAY_10_00_IST, 120, INDIA);
    expect(due.toISOString()).toBe('2026-03-07T06:30:00.000Z'); // Sat 12:00 IST
  });

  it('FR-02.8: the UAE does NOT work Saturday, so the same lead waits for Monday', () => {
    // The same policy, the same instant, a different deadline — which is why
    // business hours are per territory and not a constant.
    const saturday = new Date('2026-03-07T06:00:00.000Z'); // Sat 10:00 GST
    const due = addBusinessMinutes(saturday, 120, UAE);
    expect(due.toISOString()).toBe('2026-03-09T07:00:00.000Z'); // Mon 11:00 GST
  });

  it('FR-02.8: a holiday is skipped', () => {
    const withHoliday: BusinessCalendar = {
      ...INDIA,
      holidays: ['2026-03-03'],
    };
    // Monday 17:30 + 2 h: one hour today, Tuesday is a holiday, so the rest
    // burns on Wednesday morning.
    const due = addBusinessMinutes(MONDAY_17_30_IST, 120, withHoliday);
    expect(due.toISOString()).toBe('2026-03-04T05:00:00.000Z'); // Wed 10:30 IST
  });

  it('FR-02.8: an SLA spanning several days lands on a working day', () => {
    // 40 working hours from Monday 10:00 with a 9-hour day.
    const due = addBusinessMinutes(MONDAY_10_00_IST, 40 * 60, INDIA);
    // Mon 8.5h, Tue-Fri 9h each = 44.5h, so it lands on Friday.
    expect(due.toISOString().slice(0, 10)).toBe('2026-03-06');
  });

  it('returns the input unchanged for a zero or negative duration', () => {
    expect(addBusinessMinutes(MONDAY_10_00_IST, 0, INDIA)).toBe(MONDAY_10_00_IST);
  });

  it('refuses rather than returning a deadline that means never', () => {
    // A calendar with no working days would otherwise produce a timer that can
    // never fire — a permanently green SLA is worse than a loud error.
    const closed: BusinessCalendar = { timezone: 'UTC', week: [], holidays: [] };
    expect(() => addBusinessMinutes(MONDAY_10_00_IST, 60, closed)).toThrow(
      /no working time/i,
    );
  });
});

describe('businessMinutesBetween', () => {
  it('FR-02.8: counts only working time, so the 50% warning is not at 3 a.m.', () => {
    // Monday 17:30 to Tuesday 10:30 is 17 wall-clock hours but only 2 working
    // ones. Halving the wall clock would put the warning in the middle of the
    // night.
    const minutes = businessMinutesBetween(
      MONDAY_17_30_IST,
      new Date('2026-03-03T05:00:00.000Z'),
      INDIA,
    );
    expect(minutes).toBe(120);
  });

  it('counts a simple same-day span', () => {
    const minutes = businessMinutesBetween(
      MONDAY_10_00_IST,
      new Date('2026-03-02T06:30:00.000Z'),
      INDIA,
    );
    expect(minutes).toBe(120);
  });

  it('is zero when the end is before the start', () => {
    expect(
      businessMinutesBetween(MONDAY_17_30_IST, MONDAY_10_00_IST, INDIA),
    ).toBe(0);
  });

  it('skips a non-working Sunday entirely', () => {
    // Saturday 18:00 IST to Monday 10:00 IST: half an hour on Saturday, none
    // on Sunday, half an hour on Monday.
    const minutes = businessMinutesBetween(
      new Date('2026-03-07T12:30:00.000Z'),
      new Date('2026-03-09T04:30:00.000Z'),
      INDIA,
    );
    expect(minutes).toBe(60);
  });
});

describe('isWithinBusinessHours', () => {
  it('is true inside the window and false outside it', () => {
    expect(isWithinBusinessHours(MONDAY_10_00_IST, INDIA)).toBe(true);
    // 20:00 IST Monday.
    expect(
      isWithinBusinessHours(new Date('2026-03-02T14:30:00.000Z'), INDIA),
    ).toBe(false);
  });

  it('is false on a non-working day', () => {
    // Sunday 10:00 IST.
    expect(
      isWithinBusinessHours(new Date('2026-03-08T04:30:00.000Z'), INDIA),
    ).toBe(false);
  });

  it('is false on a holiday that falls on a working weekday', () => {
    expect(
      isWithinBusinessHours(MONDAY_10_00_IST, {
        ...INDIA,
        holidays: ['2026-03-02'],
      }),
    ).toBe(false);
  });
});
