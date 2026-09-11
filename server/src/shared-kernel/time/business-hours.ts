import { TZDate } from '@date-fns/tz';

/**
 * Business-hour arithmetic (FR-02.8, TAD 3.1).
 *
 * "Lead created 09:00 IST with a 2 h SLA ... at 11:01 IST with no logged
 * activity, status shows Breached." That sentence hides three problems a naive
 * `created + 2h` gets wrong:
 *
 *   - **Closing time.** A lead arriving at 18:00 with a 2 h SLA is not due at
 *     20:00; it is due at 10:30 the next working morning.
 *   - **Non-working days.** India works Mon–Sat, the UAE Mon–Fri (Appendix B).
 *     The same policy produces different deadlines in each.
 *   - **DST.** Deadlines are computed by walking wall-clock working windows in
 *     the territory's zone, not by adding milliseconds to an instant, so a
 *     transition does not move anyone's deadline by an hour.
 *
 * Pure on purpose: hours and holidays come in as data, so this is testable
 * without a database and reusable by anything else that needs working time.
 * TAD 3.1 keeps this arithmetic in the app rather than in SQL for the same
 * reason.
 */

/** A working window on one ISO weekday (1 = Monday … 7 = Sunday). */
export interface WorkingDay {
  readonly dayOfWeek: number;
  /** Local wall-clock `HH:mm` or `HH:mm:ss`. */
  readonly opensAt: string;
  readonly closesAt: string;
}

export interface BusinessCalendar {
  /** IANA zone, e.g. `Asia/Kolkata`. */
  readonly timezone: string;
  readonly week: readonly WorkingDay[];
  /** `YYYY-MM-DD` dates that are not worked, whatever the weekday says. */
  readonly holidays: readonly string[];
}

/** How far to walk before concluding the calendar can never satisfy the ask. */
const MAX_DAYS_SCANNED = 400;

/**
 * The instant `minutes` of working time after `from`.
 *
 * If `from` falls outside a working window the clock starts at the next
 * opening — an SLA does not burn overnight.
 */
export function addBusinessMinutes(
  from: Date,
  minutes: number,
  calendar: BusinessCalendar,
): Date {
  if (minutes <= 0) return from;

  const windows = indexWeek(calendar.week);
  const holidays = new Set(calendar.holidays);

  let remaining = minutes;
  let cursor = new TZDate(from, calendar.timezone);

  for (let scanned = 0; scanned < MAX_DAYS_SCANNED; scanned += 1) {
    const day = windows.get(isoDayOf(cursor));
    const isHoliday = holidays.has(dateKeyOf(cursor));

    if (!day || isHoliday) {
      cursor = startOfNextDay(cursor);
      continue;
    }

    const opens = atLocalTime(cursor, day.opensAt);
    const closes = atLocalTime(cursor, day.closesAt);

    // Before opening: the clock has not started yet.
    if (cursor.getTime() < opens.getTime()) {
      cursor = opens;
    }

    // After closing: nothing left to burn today.
    if (cursor.getTime() >= closes.getTime()) {
      cursor = startOfNextDay(cursor);
      continue;
    }

    const availableMinutes = (closes.getTime() - cursor.getTime()) / 60_000;

    if (remaining <= availableMinutes) {
      return new Date(cursor.getTime() + remaining * 60_000);
    }

    remaining -= availableMinutes;
    cursor = startOfNextDay(cursor);
  }

  // A calendar with no working days at all. Refusing is better than returning
  // a deadline that silently means "never" — an SLA nobody can meet should
  // surface as a configuration error, not as a permanently green timer.
  throw new Error(
    `Cannot add ${minutes} business minutes: no working time found within ` +
      `${MAX_DAYS_SCANNED} days. Check the business hours for ${calendar.timezone}.`,
  );
}

/**
 * Working minutes between two instants.
 *
 * Used for the 50% warning: rather than halving the elapsed wall-clock time —
 * which would fire at 3 a.m. for an overnight SLA — the warning is placed at
 * half the *working* minutes.
 */
export function businessMinutesBetween(
  from: Date,
  to: Date,
  calendar: BusinessCalendar,
): number {
  if (to.getTime() <= from.getTime()) return 0;

  const windows = indexWeek(calendar.week);
  const holidays = new Set(calendar.holidays);

  let total = 0;
  let cursor = new TZDate(from, calendar.timezone);
  const end = new TZDate(to, calendar.timezone);

  for (let scanned = 0; scanned < MAX_DAYS_SCANNED; scanned += 1) {
    if (cursor.getTime() >= end.getTime()) return total;

    const day = windows.get(isoDayOf(cursor));
    if (!day || holidays.has(dateKeyOf(cursor))) {
      cursor = startOfNextDay(cursor);
      continue;
    }

    const opens = atLocalTime(cursor, day.opensAt);
    const closes = atLocalTime(cursor, day.closesAt);

    const windowStart = Math.max(cursor.getTime(), opens.getTime());
    const windowEnd = Math.min(end.getTime(), closes.getTime());

    if (windowEnd > windowStart) {
      total += (windowEnd - windowStart) / 60_000;
    }

    cursor = startOfNextDay(cursor);
  }

  return total;
}

/**
 * The start of the working day `days` working days after `from`.
 *
 * What a playbook offset means (FR-05.5). A five-step cadence applied on a
 * Thursday must not put "day 2" on a Saturday, and a task due at 02:00 because
 * that is when the automation ran is a task nobody sees — so the result is
 * always the opening of a working day, not an instant plus an interval.
 *
 * `days = 0` is today when today is a working day and the day is not over, and
 * the next working day otherwise. A "day 0" task created at 7 p.m. belongs to
 * tomorrow morning, not to tonight.
 */
export function addBusinessDays(
  from: Date,
  days: number,
  calendar: BusinessCalendar,
): Date {
  const windows = indexWeek(calendar.week);
  const holidays = new Set(calendar.holidays);

  let cursor = new TZDate(from, calendar.timezone);
  let remaining = days;

  for (let scanned = 0; scanned < MAX_DAYS_SCANNED; scanned += 1) {
    const day = windows.get(isoDayOf(cursor));
    const working = Boolean(day) && !holidays.has(dateKeyOf(cursor));

    if (working) {
      const opens = atLocalTime(cursor, day!.opensAt);
      const closes = atLocalTime(cursor, day!.closesAt);
      // A day only counts once there is still working time left in it. An
      // evening "day 0" belongs to tomorrow morning, not to tonight.
      const usable = cursor.getTime() < closes.getTime();

      if (usable) {
        if (remaining === 0) {
          // Inside the window, keep the time of day; before it, wait for the
          // opening. Never before opening, never after close.
          return new Date(Math.max(cursor.getTime(), opens.getTime()));
        }
        remaining -= 1;
      }
    }

    cursor = startOfNextDay(cursor);
  }

  throw new Error(
    `Could not find ${days} working day(s) within ${MAX_DAYS_SCANNED} days. ` +
      `Check the business hours for ${calendar.timezone}.`,
  );
}

/** Is this instant inside a working window? */
export function isWithinBusinessHours(
  at: Date,
  calendar: BusinessCalendar,
): boolean {
  const zoned = new TZDate(at, calendar.timezone);
  const day = indexWeek(calendar.week).get(isoDayOf(zoned));
  if (!day) return false;
  if (calendar.holidays.includes(dateKeyOf(zoned))) return false;

  const time = zoned.getTime();
  return (
    time >= atLocalTime(zoned, day.opensAt).getTime() &&
    time < atLocalTime(zoned, day.closesAt).getTime()
  );
}

function indexWeek(week: readonly WorkingDay[]): Map<number, WorkingDay> {
  return new Map(week.map((day) => [day.dayOfWeek, day]));
}

/** ISO weekday: JavaScript's Sunday is 0, ISO-8601's is 7. */
function isoDayOf(date: TZDate): number {
  const day = date.getDay();
  return day === 0 ? 7 : day;
}

function dateKeyOf(date: TZDate): string {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

/**
 * The same calendar day at a given wall-clock time, in the calendar's zone.
 *
 * Constructed from local components rather than by adding an offset, which is
 * what keeps it correct across a DST boundary: "09:30 in Kolkata" stays 09:30.
 */
function atLocalTime(reference: TZDate, time: string): TZDate {
  const [hours = '0', minutes = '0', seconds = '0'] = time.split(':');
  return new TZDate(
    reference.getFullYear(),
    reference.getMonth(),
    reference.getDate(),
    Number(hours),
    Number(minutes),
    Number(seconds),
    0,
    reference.timeZone,
  );
}

function startOfNextDay(reference: TZDate): TZDate {
  return new TZDate(
    reference.getFullYear(),
    reference.getMonth(),
    reference.getDate() + 1,
    0,
    0,
    0,
    0,
    reference.timeZone,
  );
}
