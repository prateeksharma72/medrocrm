/**
 * Money (TAD 3.1).
 *
 * Amounts are `numeric(18,2)` in PostgreSQL and integer minor units (paise,
 * fils, cents) in the application. Never a float: 0.1 + 0.2 is not 0.3, and a
 * quote total off by a paisa is a quote the customer disputes.
 *
 * Every persisted amount carries its `currency`, plus `amount_base` in INR
 * computed at write time from a snapshotted FX rate — so a report run next year
 * shows what a deal was worth when it closed, not at today's rate (FR-04.2).
 */
export const SUPPORTED_CURRENCIES = ['INR', 'AED', 'USD'] as const;
export type Currency = (typeof SUPPORTED_CURRENCIES)[number];

/** All three supported currencies use 2 decimal places. */
const MINOR_UNIT_EXPONENT = 2;
const MINOR_UNITS_PER_MAJOR = 10 ** MINOR_UNIT_EXPONENT;

export const BASE_CURRENCY: Currency = 'INR';

export interface Money {
  /** Integer minor units: 1234 INR minor units is 12.34 rupees. */
  readonly minor: bigint;
  readonly currency: Currency;
}

export function isCurrency(value: unknown): value is Currency {
  return (
    typeof value === 'string' &&
    (SUPPORTED_CURRENCIES as readonly string[]).includes(value)
  );
}

export function money(minor: bigint | number, currency: Currency): Money {
  if (typeof minor === 'number' && !Number.isInteger(minor)) {
    throw new TypeError(
      `Money must be whole minor units, got ${minor}. ` +
        'Use fromDecimalString for a major-unit value.',
    );
  }
  return { minor: BigInt(minor), currency };
}

export function zero(currency: Currency): Money {
  return { minor: 0n, currency };
}

/**
 * Parses the canonical decimal form — what `numeric(18,2)` returns from the
 * driver, and what an API payload carries.
 */
export function fromDecimalString(value: string, currency: Currency): Money {
  const match = /^(-?)(\d+)(?:\.(\d+))?$/.exec(value.trim());
  if (!match) throw new TypeError(`Not a decimal amount: ${value}`);

  const [, sign, whole = '0', fraction = ''] = match;
  if (fraction.length > MINOR_UNIT_EXPONENT) {
    throw new TypeError(
      `${value} has more precision than ${currency} supports ` +
        `(${MINOR_UNIT_EXPONENT} decimal places)`,
    );
  }

  const padded = fraction.padEnd(MINOR_UNIT_EXPONENT, '0');
  const minor = BigInt(whole) * BigInt(MINOR_UNITS_PER_MAJOR) + BigInt(padded);
  return { minor: sign === '-' ? -minor : minor, currency };
}

/** The form written to `numeric(18,2)` and returned over the API. */
export function toDecimalString(value: Money): string {
  const negative = value.minor < 0n;
  const abs = negative ? -value.minor : value.minor;
  const whole = abs / BigInt(MINOR_UNITS_PER_MAJOR);
  const fraction = abs % BigInt(MINOR_UNITS_PER_MAJOR);
  const fractionText = fraction.toString().padStart(MINOR_UNIT_EXPONENT, '0');
  return `${negative ? '-' : ''}${whole}.${fractionText}`;
}

function assertSameCurrency(a: Money, b: Money): void {
  if (a.currency !== b.currency) {
    throw new TypeError(
      `Cannot combine ${a.currency} with ${b.currency}. ` +
        'Convert to a common currency first — there is no implicit rate.',
    );
  }
}

export function add(a: Money, b: Money): Money {
  assertSameCurrency(a, b);
  return { minor: a.minor + b.minor, currency: a.currency };
}

export function subtract(a: Money, b: Money): Money {
  assertSameCurrency(a, b);
  return { minor: a.minor - b.minor, currency: a.currency };
}

export function compare(a: Money, b: Money): -1 | 0 | 1 {
  assertSameCurrency(a, b);
  return a.minor < b.minor ? -1 : a.minor > b.minor ? 1 : 0;
}

export function equals(a: Money, b: Money): boolean {
  return a.currency === b.currency && a.minor === b.minor;
}

export function isNegative(value: Money): boolean {
  return value.minor < 0n;
}

/**
 * Multiplies by a decimal factor (quantity, discount, probability) with
 * half-up rounding on the minor unit — the rounding a finance team expects on
 * an invoice line.
 *
 * The factor is a string so float error stays out of the input as well as the
 * arithmetic: "0.175" is exact here, 0.175 as a double is not.
 */
export function multiply(value: Money, factor: string): Money {
  const match = /^(-?)(\d+)(?:\.(\d+))?$/.exec(factor.trim());
  if (!match) throw new TypeError(`Not a decimal factor: ${factor}`);

  const [, sign, whole = '0', fraction = ''] = match;
  const scale = BigInt(10 ** fraction.length);
  const scaledFactor = BigInt(whole + fraction);

  const rounded = halfUpDivide(value.minor * scaledFactor, scale);
  return { minor: sign === '-' ? -rounded : rounded, currency: value.currency };
}

/**
 * Converts to the INR reporting base at an explicit, snapshotted rate. The rate
 * is always passed in — this module never looks one up, because the rate that
 * matters is the one stored on the record (FR-04.2).
 */
export function toBase(value: Money, rateToInr: string): Money {
  if (value.currency === BASE_CURRENCY) return value;
  return { ...multiply(value, rateToInr), currency: BASE_CURRENCY };
}

/** Round-half-up on a bigint quotient, sign-aware. */
function halfUpDivide(numerator: bigint, denominator: bigint): bigint {
  const negative = numerator < 0n;
  const abs = negative ? -numerator : numerator;
  const quotient = abs / denominator;
  const remainder = abs % denominator;
  const rounded = remainder * 2n >= denominator ? quotient + 1n : quotient;
  return negative ? -rounded : rounded;
}

/**
 * Splits an amount into n parts with no lost or invented paise: the remainder
 * is spread one minor unit at a time across the leading parts. Used by deal
 * splits (FR-04.7) and instalment milestones (FR-07.3).
 */
export function allocate(value: Money, parts: number): Money[] {
  if (!Number.isInteger(parts) || parts < 1) {
    throw new TypeError(`Cannot split into ${parts} parts`);
  }
  const n = BigInt(parts);
  const base = value.minor / n;
  let remainder = value.minor - base * n;
  const step = remainder < 0n ? -1n : 1n;

  return Array.from({ length: parts }, () => {
    let share = base;
    if (remainder !== 0n) {
      share += step;
      remainder -= step;
    }
    return { minor: share, currency: value.currency };
  });
}
