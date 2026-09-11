/**
 * Task recurrence (FR-05.4), as an RRULE subset.
 *
 * `FREQ=DAILY|WEEKLY|MONTHLY` with optional `INTERVAL` and `COUNT`. Stored as
 * an RFC 5545 string rather than three columns, so supporting more of the
 * standard later is a parser change and not a migration — and so a rule pasted
 * from a calendar export is at least recognisable.
 *
 * What is deliberately NOT supported: BYDAY, BYMONTHDAY, UNTIL, and anything
 * that needs a timezone of its own. A recurring follow-up is "every week until
 * I stop caring", not a calendar invite.
 */
export type Frequency = 'DAILY' | 'WEEKLY' | 'MONTHLY';

export interface Recurrence {
  readonly freq: Frequency;
  readonly interval: number;
  /** Total occurrences including the first, or null for open-ended. */
  readonly count: number | null;
}

export class InvalidRecurrenceError extends Error {}

const FREQUENCIES = new Set<Frequency>(['DAILY', 'WEEKLY', 'MONTHLY']);

/**
 * Parses `FREQ=WEEKLY;INTERVAL=2;COUNT=5`.
 *
 * Throws rather than returning null on anything it does not understand. A rule
 * that silently parsed to "no recurrence" would produce a task that simply
 * never repeats, and nobody would notice until the follow-up that mattered did
 * not appear.
 */
export function parseRecurrence(rule: string): Recurrence {
  const parts = new Map<string, string>();

  for (const segment of rule.split(';')) {
    const trimmed = segment.trim();
    if (!trimmed) continue;
    const equals = trimmed.indexOf('=');
    if (equals === -1) {
      throw new InvalidRecurrenceError(`"${trimmed}" is not NAME=VALUE.`);
    }
    parts.set(
      trimmed.slice(0, equals).trim().toUpperCase(),
      trimmed.slice(equals + 1).trim().toUpperCase(),
    );
  }

  const freq = parts.get('FREQ') as Frequency | undefined;
  if (!freq || !FREQUENCIES.has(freq)) {
    throw new InvalidRecurrenceError(
      `FREQ must be one of ${[...FREQUENCIES].join(', ')}.`,
    );
  }

  const interval = parts.has('INTERVAL') ? Number(parts.get('INTERVAL')) : 1;
  if (!Number.isInteger(interval) || interval < 1 || interval > 365) {
    throw new InvalidRecurrenceError('INTERVAL must be a whole number from 1 to 365.');
  }

  const count = parts.has('COUNT') ? Number(parts.get('COUNT')) : null;
  if (count !== null && (!Number.isInteger(count) || count < 1 || count > 1000)) {
    throw new InvalidRecurrenceError('COUNT must be a whole number from 1 to 1000.');
  }

  for (const key of parts.keys()) {
    if (!['FREQ', 'INTERVAL', 'COUNT'].includes(key)) {
      throw new InvalidRecurrenceError(
        `"${key}" is not supported. Only FREQ, INTERVAL and COUNT are.`,
      );
    }
  }

  return { freq, interval, count };
}

/**
 * The occurrence after `from`.
 *
 * **Month-end is the case worth reading.** A task due on the 31st, repeating
 * monthly, has no 31 February. Naively adding a month to 31 January in
 * JavaScript gives 3 March, which silently moves the task into the wrong month
 * and then keeps it there — every subsequent occurrence is computed from the
 * drifted date. Clamping to the last day of the target month instead gives 28
 * February and, crucially, the recurrence is always computed from the ORIGINAL
 * day-of-month, so March comes back to the 31st.
 */
export function nextOccurrence(
  recurrence: Recurrence,
  from: Date,
  /** The first occurrence, which anchors the day-of-month for MONTHLY. */
  anchor: Date = from,
): Date {
  switch (recurrence.freq) {
    case 'DAILY':
      return shiftDays(from, recurrence.interval);

    case 'WEEKLY':
      return shiftDays(from, 7 * recurrence.interval);

    case 'MONTHLY':
    default:
      return shiftMonths(from, recurrence.interval, anchor);
  }
}

/**
 * How many occurrences have already happened, so COUNT can be honoured.
 *
 * The caller knows how many tasks the chain has produced; this only decides
 * whether another is owed.
 */
export function hasMoreOccurrences(
  recurrence: Recurrence,
  occurrencesSoFar: number,
): boolean {
  if (recurrence.count === null) return true;
  return occurrencesSoFar < recurrence.count;
}

function shiftDays(from: Date, days: number): Date {
  const next = new Date(from.getTime());
  next.setUTCDate(next.getUTCDate() + days);
  return next;
}

/**
 * `from` plus `months`, with the day-of-month taken from `anchor` and clamped
 * to the length of the target month.
 */
function shiftMonths(from: Date, months: number, anchor: Date): Date {
  const targetMonth = from.getUTCMonth() + months;
  const year = from.getUTCFullYear() + Math.floor(targetMonth / 12);
  const month = ((targetMonth % 12) + 12) % 12;

  const wantedDay = anchor.getUTCDate();
  const daysInMonth = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();

  return new Date(
    Date.UTC(
      year,
      month,
      Math.min(wantedDay, daysInMonth),
      from.getUTCHours(),
      from.getUTCMinutes(),
      from.getUTCSeconds(),
      from.getUTCMilliseconds(),
    ),
  );
}
