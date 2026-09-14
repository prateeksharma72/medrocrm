import { z } from 'zod';

/**
 * Building blocks for query-string schemas (NFR-04: Zod on every route).
 *
 * Query values arrive as strings — or as arrays, when a parameter is repeated
 * (`?limit=1&limit=2`), which every builder here rejects. Each one coerces to
 * the type the service expects and bounds it, so a hostile `limit=-1` or
 * `from=not-a-date` is a 400 naming the field instead of a Postgres error.
 *
 * Exposed as one object so a controller never needs its own `zod` import to
 * describe a query.
 */
export const qs = {
  object: <T extends z.ZodRawShape>(shape: T) => z.object(shape),
  uuid: () => z.string().uuid().optional(),
  requiredUuid: () => z.string().uuid(),
  text: (max = 200) => z.string().trim().max(max).optional(),
  requiredText: (max = 200) => z.string().trim().min(1).max(max),
  oneOf: <T extends [string, ...string[]]>(values: T) => z.enum(values).optional(),
  limit: (max = 200) => z.coerce.number().int().min(1).max(max).optional(),
  nonNegative: () => z.coerce.number().finite().min(0).optional(),
  positiveInt: () => z.coerce.number().int().min(1).max(1_000_000),
  flag: () =>
    z
      .enum(['true', 'false'])
      .transform((value) => value === 'true')
      .optional(),
  date: () => z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Expected YYYY-MM-DD.').optional(),
  /** A date or a full ISO timestamp with offset. */
  instant: () =>
    z
      .union([z.string().datetime({ offset: true }), z.string().regex(/^\d{4}-\d{2}-\d{2}$/)])
      .optional(),
  cursor: () => z.string().max(512).optional(),
  record: () => z.record(z.unknown()),
  numberRecord: () => z.record(z.coerce.number().finite()),
  boolean: () => z.boolean(),
};
