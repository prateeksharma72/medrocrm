import { uuidv7 as generate } from 'uuidv7';

/**
 * UUIDv7 identity generation (ADR-04).
 *
 * v7 is time-ordered, so primary keys cluster by creation time and B-tree
 * inserts stay at the right edge of the index instead of scattering the way v4
 * does. Generating in the application (never a v4 default in DDL) is what lets
 * the PWA mint an id offline and replay the write on reconnect without a
 * server round trip (FR-15.1).
 */
export type Uuid = string & { readonly __brand: 'uuid' };

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export function newId(): Uuid {
  return generate() as Uuid;
}

export function isUuid(value: unknown): value is Uuid {
  return typeof value === 'string' && UUID_RE.test(value);
}

/** Throws rather than returning a boolean, for use at trust boundaries. */
export function assertUuid(value: unknown, what = 'id'): asserts value is Uuid {
  if (!isUuid(value)) {
    throw new TypeError(`${what} is not a valid UUID: ${String(value)}`);
  }
}

/** The version nibble. Useful in tests and when auditing imported data. */
export function uuidVersion(value: string): number | null {
  return isUuid(value) ? Number.parseInt(value[14] as string, 16) : null;
}

/**
 * The embedded millisecond timestamp, so a record's creation time can be read
 * straight off its id. Returns null for any UUID that is not v7.
 */
export function timestampOf(value: string): Date | null {
  if (uuidVersion(value) !== 7) return null;
  const hex = value.replace(/-/g, '').slice(0, 12);
  return new Date(Number.parseInt(hex, 16));
}
