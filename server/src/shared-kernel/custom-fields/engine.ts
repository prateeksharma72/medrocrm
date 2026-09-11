import { z } from 'zod';
import { ValidationError, type FieldError } from '../errors/problem.js';

/**
 * The custom-field engine (FR-12.4, ADR-02).
 *
 * Custom fields are values in a `custom_fields JSONB` column, not rows in an
 * EAV table (ADR-02). That buys indexable, transactional storage and costs one
 * thing: the database can no longer type-check them. This engine is what pays
 * that cost back — it compiles the definitions into a Zod schema at runtime, so
 * a custom field is validated exactly as strictly as a real column.
 *
 * It lives in the shared kernel because every object with custom fields
 * validates the same way, and the `admin` module owns the definitions but must
 * not be a dependency of every module that writes a record.
 *
 * The schema is rebuilt from definitions rather than cached forever: adding a
 * field must take effect without a deployment (FR-12.4), so a stale compiled
 * schema would be a correctness bug, not just a performance one. Callers cache
 * per request.
 */

export type CustomFieldType =
  | 'text'
  | 'number'
  | 'currency'
  | 'date'
  | 'picklist'
  | 'multi_picklist'
  | 'checkbox'
  | 'url'
  | 'lookup';

export interface CustomFieldDefinition {
  readonly key: string;
  readonly label: string;
  readonly fieldType: CustomFieldType;
  readonly required: boolean;
  readonly config: CustomFieldConfig;
}

export interface CustomFieldConfig {
  readonly minLength?: number;
  readonly maxLength?: number;
  readonly min?: number;
  readonly max?: number;
  /** Allowed values for picklist / multi_picklist, resolved from `picklist_value`. */
  readonly options?: readonly string[];
  /** Target object for a lookup, e.g. 'account'. */
  readonly objectType?: string;
}

const MAX_TEXT_LENGTH = 4000;

/**
 * Compiles definitions into a validator for one object's `custom_fields`.
 *
 * `.strict()` is the important part: an unknown key is an error, not something
 * quietly stored. Without it a typo in `cf.emplyee_count` would write a field
 * nothing ever reads and no filter would ever match — a silent data-loss bug
 * that surfaces weeks later as "the report is wrong".
 */
export function buildCustomFieldSchema(
  definitions: readonly CustomFieldDefinition[],
): z.ZodTypeAny {
  const shape: Record<string, z.ZodTypeAny> = {};

  for (const definition of definitions) {
    const base = schemaForType(definition);
    shape[definition.key] = definition.required
      ? base
      : base.nullish().transform((value) => value ?? undefined);
  }

  return z.object(shape).strict();
}

function schemaForType(definition: CustomFieldDefinition): z.ZodTypeAny {
  const { fieldType, config } = definition;

  switch (fieldType) {
    case 'text': {
      let schema = z.string();
      if (config.minLength !== undefined) schema = schema.min(config.minLength);
      schema = schema.max(config.maxLength ?? MAX_TEXT_LENGTH);
      return schema;
    }

    case 'number': {
      let schema = z.number().finite();
      if (config.min !== undefined) schema = schema.min(config.min);
      if (config.max !== undefined) schema = schema.max(config.max);
      return schema;
    }

    case 'currency':
      // A money amount, held to two decimals to match `numeric(18,2)`
      // (TAD 3.1). Validating it here stops a third decimal reaching the
      // database and being silently rounded into a figure nobody typed.
      return z
        .number()
        .finite()
        .refine((value) => Number.isInteger(Math.round(value * 100) - value * 100) || decimals(value) <= 2, {
          message: 'A currency value may have at most two decimal places.',
        });

    case 'date':
      // Date-only, stored as an ISO string in JSONB. Not a timestamp: a
      // custom date field means a calendar day, and attaching a time to it
      // would make it shift across timezones (TAD 3.1, NFR-13).
      return z
        .string()
        .regex(/^\d{4}-\d{2}-\d{2}$/, 'Expected a date as YYYY-MM-DD.')
        .refine((value) => !Number.isNaN(Date.parse(value)), {
          message: 'Not a real calendar date.',
        });

    case 'picklist': {
      const options = config.options ?? [];
      // An empty picklist accepts nothing. That is correct and deliberate: the
      // alternative is accepting anything, which silently defeats the point of
      // the field being a picklist at all.
      return z.string().refine((value) => options.includes(value), {
        message: `Expected one of: ${options.join(', ') || '(no values configured)'}.`,
      });
    }

    case 'multi_picklist': {
      const options = config.options ?? [];
      return z
        .array(
          z.string().refine((value) => options.includes(value), {
            message: `Expected one of: ${options.join(', ') || '(no values configured)'}.`,
          }),
        )
        .refine((values) => new Set(values).size === values.length, {
          message: 'Values must be unique.',
        });
    }

    case 'checkbox':
      return z.boolean();

    case 'url':
      return z
        .string()
        .url()
        .refine((value) => /^https?:\/\//i.test(value), {
          // Anything else is a stored-XSS vector the moment the SPA renders it
          // as a link (NFR-04).
          message: 'Only http and https URLs are allowed.',
        });

    case 'lookup':
      return z.string().uuid('A lookup must reference a record id.');
  }
}

function decimals(value: number): number {
  const text = String(value);
  const dot = text.indexOf('.');
  return dot === -1 ? 0 : text.length - dot - 1;
}

/**
 * Validates a write's `custom_fields` and returns the parsed object.
 *
 * Errors come back as `cf.<key>` field errors so the SPA can attach each one to
 * the control that produced it — the same path the field takes in payloads,
 * filters and sorts (TAD 2.9).
 */
export function validateCustomFields(
  value: unknown,
  definitions: readonly CustomFieldDefinition[],
): Record<string, unknown> {
  const schema = buildCustomFieldSchema(definitions);
  const result = schema.safeParse(value ?? {});

  if (!result.success) {
    const errors: FieldError[] = result.error.issues.map((issue) => ({
      field: issue.path.length > 0 ? `cf.${issue.path.join('.')}` : 'cf',
      code: issue.code,
      detail:
        issue.code === 'unrecognized_keys'
          ? `Unknown custom field: ${
              (issue as { keys?: string[] }).keys?.join(', ') ?? 'unknown'
            }.`
          : issue.message,
    }));
    throw new ValidationError(errors);
  }

  // Drop the keys an optional-but-absent field left as undefined, so the JSONB
  // stores `{}` rather than `{"key": null}` — a null in JSONB is a value, and
  // it would make `cf.key:null:` match records that never had the field.
  return Object.fromEntries(
    Object.entries(result.data as Record<string, unknown>).filter(
      ([, entry]) => entry !== undefined,
    ),
  );
}

/** The SQL comparison type for `cf.<key>` in the filter DSL. */
export function sqlTypeFor(
  fieldType: CustomFieldType,
): 'text' | 'numeric' | 'boolean' | 'date' {
  switch (fieldType) {
    case 'number':
    case 'currency':
      return 'numeric';
    case 'checkbox':
      return 'boolean';
    case 'date':
      return 'date';
    default:
      return 'text';
  }
}
