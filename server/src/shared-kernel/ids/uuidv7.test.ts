import { describe, expect, it } from 'vitest';
import { assertUuid, isUuid, newId, timestampOf, uuidVersion } from './uuidv7.js';

describe('UUIDv7 (ADR-04)', () => {
  it('generates version 7 ids', () => {
    expect(uuidVersion(newId())).toBe(7);
  });

  it('generates ids that sort in creation order', () => {
    // The property the whole ADR rests on: lexical order equals time order,
    // so B-tree inserts stay at the right edge of the index.
    const ids = Array.from({ length: 200 }, () => newId());
    expect([...ids].sort()).toEqual(ids);
  });

  it('embeds a timestamp close to now', () => {
    const before = Date.now();
    const at = timestampOf(newId());
    expect(at).not.toBeNull();
    expect(at!.getTime()).toBeGreaterThanOrEqual(before - 1_000);
    expect(at!.getTime()).toBeLessThanOrEqual(Date.now() + 1_000);
  });

  it('returns no timestamp for a non-v7 uuid', () => {
    expect(timestampOf('f47ac10b-58cc-4372-a567-0e02b2c3d479')).toBeNull();
  });

  it('rejects malformed values at a trust boundary', () => {
    expect(isUuid('not-a-uuid')).toBe(false);
    expect(isUuid('')).toBe(false);
    expect(isUuid(null)).toBe(false);
    expect(() => assertUuid('nope', 'tenantId')).toThrow(/tenantId is not a valid UUID/);
  });

  it('produces no collisions across a burst in the same millisecond', () => {
    const ids = new Set(Array.from({ length: 10_000 }, () => newId()));
    expect(ids.size).toBe(10_000);
  });
});
