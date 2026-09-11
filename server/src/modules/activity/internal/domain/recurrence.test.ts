import { describe, expect, it } from 'vitest';
import {
  hasMoreOccurrences,
  InvalidRecurrenceError,
  nextOccurrence,
  parseRecurrence,
} from './recurrence.js';

/**
 * FR-05.4 recurrence.
 *
 * The month-end cases are the reason this is a unit test with a dozen
 * assertions rather than one integration test: they are all inputs, they are
 * all off-by-one-day bugs, and none of them needs a database.
 */
describe('recurrence', () => {
  const at = (iso: string): Date => new Date(`${iso}T09:00:00.000Z`);

  // --- parsing -------------------------------------------------------------

  it('FR-05.4: parses FREQ with an interval and a count', () => {
    expect(parseRecurrence('FREQ=WEEKLY;INTERVAL=2;COUNT=5')).toEqual({
      freq: 'WEEKLY',
      interval: 2,
      count: 5,
    });
  });

  it('FR-05.4: defaults the interval to 1 and leaves COUNT open', () => {
    expect(parseRecurrence('FREQ=DAILY')).toEqual({
      freq: 'DAILY',
      interval: 1,
      count: null,
    });
  });

  it('FR-05.4: refuses a frequency outside the supported subset', () => {
    expect(() => parseRecurrence('FREQ=YEARLY')).toThrow(InvalidRecurrenceError);
    expect(() => parseRecurrence('FREQ=HOURLY')).toThrow(InvalidRecurrenceError);
  });

  it('FR-05.4: refuses a part it does not support rather than ignoring it', () => {
    // Silently dropping BYDAY would produce a task that repeats on the wrong
    // day, which is worse than a rule that cannot be saved.
    expect(() => parseRecurrence('FREQ=WEEKLY;BYDAY=MO,WE')).toThrow(
      /BYDAY/,
    );
  });

  it('FR-05.4: refuses a malformed rule', () => {
    expect(() => parseRecurrence('WEEKLY')).toThrow(InvalidRecurrenceError);
    expect(() => parseRecurrence('FREQ=WEEKLY;INTERVAL=0')).toThrow(
      InvalidRecurrenceError,
    );
  });

  // --- daily and weekly ----------------------------------------------------

  it('FR-05.4: daily adds a day', () => {
    const next = nextOccurrence(parseRecurrence('FREQ=DAILY'), at('2026-09-11'));
    expect(next.toISOString().slice(0, 10)).toBe('2026-09-12');
  });

  it('FR-05.4: an interval multiplies the step', () => {
    const next = nextOccurrence(
      parseRecurrence('FREQ=DAILY;INTERVAL=3'),
      at('2026-09-11'),
    );
    expect(next.toISOString().slice(0, 10)).toBe('2026-09-14');
  });

  it('FR-05.4: weekly adds seven days and keeps the weekday', () => {
    const from = at('2026-09-11'); // a Friday
    const next = nextOccurrence(parseRecurrence('FREQ=WEEKLY'), from);
    expect(next.toISOString().slice(0, 10)).toBe('2026-09-18');
    expect(next.getUTCDay()).toBe(from.getUTCDay());
  });

  it('FR-05.4: the time of day is preserved', () => {
    const next = nextOccurrence(parseRecurrence('FREQ=WEEKLY'), at('2026-09-11'));
    expect(next.toISOString()).toContain('T09:00:00');
  });

  // --- monthly, and the month end ------------------------------------------

  it('FR-05.4: monthly keeps the day of the month', () => {
    const next = nextOccurrence(parseRecurrence('FREQ=MONTHLY'), at('2026-09-15'));
    expect(next.toISOString().slice(0, 10)).toBe('2026-10-15');
  });

  it('FR-05.4: the 31st clamps to the last day of a shorter month', () => {
    // Naively adding a month to 31 January gives 3 March in JavaScript, which
    // silently moves the task into the wrong month.
    const next = nextOccurrence(parseRecurrence('FREQ=MONTHLY'), at('2026-01-31'));
    expect(next.toISOString().slice(0, 10)).toBe('2026-02-28');
  });

  it('FR-05.4: a leap February clamps to the 29th', () => {
    const next = nextOccurrence(parseRecurrence('FREQ=MONTHLY'), at('2028-01-31'));
    expect(next.toISOString().slice(0, 10)).toBe('2028-02-29');
  });

  it('FR-05.4: the anchor restores the 31st after a clamped month', () => {
    // The case that makes the anchor worth having. February clamped to the
    // 28th; March must come back to the 31st rather than staying on the 28th
    // forever, which is what computing from the previous occurrence alone does.
    const anchor = at('2026-01-31');
    const february = nextOccurrence(parseRecurrence('FREQ=MONTHLY'), anchor, anchor);
    expect(february.toISOString().slice(0, 10)).toBe('2026-02-28');

    const march = nextOccurrence(
      parseRecurrence('FREQ=MONTHLY'),
      february,
      anchor,
    );
    expect(march.toISOString().slice(0, 10)).toBe('2026-03-31');
  });

  it('FR-05.4: monthly crosses a year boundary', () => {
    const next = nextOccurrence(parseRecurrence('FREQ=MONTHLY'), at('2026-12-15'));
    expect(next.toISOString().slice(0, 10)).toBe('2027-01-15');
  });

  it('FR-05.4: a monthly interval of 2 skips a month, still clamping', () => {
    const next = nextOccurrence(
      parseRecurrence('FREQ=MONTHLY;INTERVAL=2'),
      at('2025-12-31'),
    );
    expect(next.toISOString().slice(0, 10)).toBe('2026-02-28');
  });

  // --- COUNT ---------------------------------------------------------------

  it('FR-05.4: an open-ended rule always has another occurrence', () => {
    const rule = parseRecurrence('FREQ=WEEKLY');
    expect(hasMoreOccurrences(rule, 1)).toBe(true);
    expect(hasMoreOccurrences(rule, 500)).toBe(true);
  });

  it('FR-05.4: COUNT includes the first occurrence and then stops', () => {
    const rule = parseRecurrence('FREQ=WEEKLY;COUNT=3');
    expect(hasMoreOccurrences(rule, 1)).toBe(true);
    expect(hasMoreOccurrences(rule, 2)).toBe(true);
    expect(hasMoreOccurrences(rule, 3)).toBe(false);
  });
});
