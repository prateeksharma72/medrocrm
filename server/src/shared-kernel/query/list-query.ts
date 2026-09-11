import { and, asc, desc, or, sql, type SQL } from 'drizzle-orm';
import type { PgColumn } from 'drizzle-orm/pg-core';
import { ValidationError, type FieldError } from '../errors/problem.js';

/**
 * The list query contract every module uses (TAD 2.9).
 *
 * One implementation, in the shared kernel, because the alternative is fourteen
 * slightly different filter parsers — and the differences would be exactly the
 * kind nobody notices until a filter silently returns the wrong rows.
 *
 * It builds three things from a request:
 *
 *   1. **Keyset pagination**, not OFFSET. Page 500 of an OFFSET query makes
 *      PostgreSQL walk and discard 499 pages; keyset seeks straight to the
 *      cursor. It is also stable under concurrent inserts, so a lead created
 *      while a rep pages through the list cannot shift a row onto a page they
 *      already passed (NFR-01: list views under 2 s at 100k leads).
 *
 *   2. **The filter DSL** — `?filter=status:eq:new,score:gte:60` — against an
 *      allow-list of columns supplied by the caller. A field not on the list is
 *      a 400 naming the field, never a silently ignored filter, because an
 *      ignored filter returns MORE rows than asked for and that is a
 *      confidentiality bug, not a usability one.
 *
 *   3. **Custom fields** as `cf.<key>`, resolved into the object's
 *      `custom_fields` JSONB (FR-12.4). Same grammar as a real column, which is
 *      what "available in list views, filters, imports, API and reports without
 *      deployment" requires.
 *
 * What it deliberately does NOT do is authorization. The record ACL predicate
 * is passed in by the module and ANDed here. Keeping them separate means a
 * caller cannot accidentally build a filtered query with no ACL — they have to
 * pass one, and passing `undefined` is visible at the call site.
 */

/** Operators of the TAD 2.9 filter DSL. */
export const FILTER_OPERATORS = [
  'eq', 'ne', 'gt', 'gte', 'lt', 'lte', 'in', 'nin', 'like', 'null', 'nnull',
] as const;
export type FilterOperator = (typeof FILTER_OPERATORS)[number];

export interface FilterClause {
  readonly field: string;
  readonly operator: FilterOperator;
  readonly value: string;
}

export interface SortClause {
  readonly field: string;
  readonly direction: 'asc' | 'desc';
}

/** What a module declares as filterable and sortable. */
export interface ListQuerySpec {
  /** Public field name → the Drizzle column it maps to. */
  readonly columns: Readonly<Record<string, PgColumn>>;
  /** The `custom_fields` JSONB column, when the object has one. */
  readonly customFields?: PgColumn;
  /** Custom field key → its declared type, for typed JSONB comparison. */
  readonly customFieldTypes?: Readonly<Record<string, CustomFieldSqlType>>;
  /**
   * The tiebreaker column for keyset pagination. Must be unique — normally the
   * primary key. Without it a cursor on a non-unique sort column would skip or
   * repeat rows that share a value.
   */
  readonly tiebreaker: PgColumn;
  readonly defaultSort: SortClause;
  readonly maxLimit?: number;
}

export type CustomFieldSqlType = 'text' | 'numeric' | 'boolean' | 'date';

export interface ListQueryInput {
  readonly filter?: string | undefined;
  readonly sort?: string | undefined;
  readonly limit?: number | undefined;
  readonly cursor?: string | undefined;
}

export interface ListQueryPlan {
  /** Everything ANDed: filters, the ACL predicate and the cursor seek. */
  readonly where: SQL | undefined;
  readonly orderBy: SQL[];
  /** One more than requested, so the caller can tell if a next page exists. */
  readonly limit: number;
  readonly pageSize: number;
  readonly sort: SortClause;
}

const DEFAULT_LIMIT = 50;
const DEFAULT_MAX_LIMIT = 200;

/** `?filter=a:eq:1,b:gte:2` — comma-separated, colon-delimited triples. */
export function parseFilter(raw: string | undefined): FilterClause[] {
  if (!raw?.trim()) return [];

  const errors: FieldError[] = [];
  const clauses: FilterClause[] = [];

  for (const part of raw.split(',')) {
    const trimmed = part.trim();
    if (!trimmed) continue;

    // Split into at most three, so a value may itself contain a colon — a URL
    // or a timestamp would otherwise be unfilterable.
    const firstColon = trimmed.indexOf(':');
    const secondColon = trimmed.indexOf(':', firstColon + 1);

    if (firstColon === -1) {
      errors.push({
        field: 'filter',
        code: 'malformed_filter',
        detail: `"${trimmed}" is not field:operator:value.`,
      });
      continue;
    }

    const field = trimmed.slice(0, firstColon);
    const operator = (
      secondColon === -1
        ? trimmed.slice(firstColon + 1)
        : trimmed.slice(firstColon + 1, secondColon)
    ) as FilterOperator;
    const value = secondColon === -1 ? '' : trimmed.slice(secondColon + 1);

    if (!FILTER_OPERATORS.includes(operator)) {
      errors.push({
        field: 'filter',
        code: 'unknown_operator',
        detail: `Unknown operator "${operator}". Expected one of ${FILTER_OPERATORS.join(', ')}.`,
      });
      continue;
    }

    // `null` and `nnull` take no value; everything else requires one. An empty
    // `eq:` would otherwise quietly match empty strings.
    if (operator !== 'null' && operator !== 'nnull' && value === '') {
      errors.push({
        field: 'filter',
        code: 'missing_value',
        detail: `Operator "${operator}" on "${field}" requires a value.`,
      });
      continue;
    }

    clauses.push({ field, operator, value });
  }

  if (errors.length > 0) throw new ValidationError(errors);
  return clauses;
}

/** `?sort=-created_at` — leading minus means descending. */
export function parseSort(
  raw: string | undefined,
  fallback: SortClause,
): SortClause {
  if (!raw?.trim()) return fallback;
  const trimmed = raw.trim();
  return trimmed.startsWith('-')
    ? { field: trimmed.slice(1), direction: 'desc' }
    : { field: trimmed, direction: 'asc' };
}

/**
 * The cursor is the sort value and the tiebreaker, base64url'd.
 *
 * Opaque on purpose: a client that parses it starts depending on the sort
 * column, and we could not change an index without breaking pagination.
 */
export function encodeCursor(sortValue: unknown, tiebreaker: string): string {
  const payload = JSON.stringify([serialiseCursorValue(sortValue), tiebreaker]);
  return Buffer.from(payload, 'utf8').toString('base64url');
}

export function decodeCursor(cursor: string): [string | null, string] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8'));
  } catch {
    throw new ValidationError([
      { field: 'cursor', code: 'malformed_cursor', detail: 'Cursor is not valid.' },
    ]);
  }

  if (
    !Array.isArray(parsed) ||
    parsed.length !== 2 ||
    typeof parsed[1] !== 'string'
  ) {
    throw new ValidationError([
      { field: 'cursor', code: 'malformed_cursor', detail: 'Cursor is not valid.' },
    ]);
  }

  const sortValue = parsed[0];
  return [sortValue === null ? null : String(sortValue), parsed[1]];
}

function serialiseCursorValue(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  if (value instanceof Date) return value.toISOString();
  return String(value);
}

/**
 * Builds the plan.
 *
 * `aclPredicate` is required rather than optional — a module that has no ACL to
 * apply passes `undefined` explicitly, which is a visible decision at the call
 * site instead of a forgotten argument.
 */
export function buildListQuery(
  input: ListQueryInput,
  spec: ListQuerySpec,
  aclPredicate: SQL | undefined,
): ListQueryPlan {
  const maxLimit = spec.maxLimit ?? DEFAULT_MAX_LIMIT;
  const pageSize = Math.min(Math.max(input.limit ?? DEFAULT_LIMIT, 1), maxLimit);

  const sort = parseSort(input.sort, spec.defaultSort);
  const sortColumn = resolveSortColumn(sort.field, spec);

  const conditions: SQL[] = [];
  if (aclPredicate) conditions.push(aclPredicate);

  for (const clause of parseFilter(input.filter)) {
    conditions.push(buildCondition(clause, spec));
  }

  if (input.cursor) {
    conditions.push(buildCursorSeek(input.cursor, sortColumn, sort, spec));
  }

  const direction = sort.direction === 'desc' ? desc : asc;

  return {
    where: conditions.length > 0 ? and(...conditions) : undefined,
    // The tiebreaker always trails the sort column, in the same direction, so
    // the ordering is total and the cursor comparison below is exact.
    orderBy: [direction(sortColumn), direction(spec.tiebreaker)],
    // One extra row is how the caller learns there is a next page without a
    // second COUNT query over the same predicate.
    limit: pageSize + 1,
    pageSize,
    sort,
  };
}

/**
 * The keyset seek.
 *
 * `(sort, tiebreaker) > (cursorSort, cursorTiebreaker)` as an explicit OR
 * rather than a row-value comparison, because the sort column may be NULLable
 * and row-value comparison with NULL does not do what it looks like it does.
 */
function buildCursorSeek(
  cursor: string,
  sortColumn: PgColumn,
  sort: SortClause,
  spec: ListQuerySpec,
): SQL {
  const [sortValue, tiebreakerValue] = decodeCursor(cursor);
  const descending = sort.direction === 'desc';

  if (sortValue === null) {
    // A null sort value sorts last ascending; the only rows still to come are
    // those with the same null and a greater tiebreaker.
    return and(
      sql`${sortColumn} IS NULL`,
      beyond(spec.tiebreaker, tiebreakerValue, descending),
    )!;
  }

  return or(
    beyond(sortColumn, sortValue, descending),
    and(
      sql`${sortColumn} = ${castFor(sortColumn, sortValue)}`,
      beyond(spec.tiebreaker, tiebreakerValue, descending),
    ),
  )!;
}

/**
 * A cursor comparison, built as raw SQL rather than with Drizzle's `gt`/`lt`.
 *
 * Those helpers push the value through the COLUMN's mapper, which for a
 * timestamp column calls `.toISOString()` — and a cursor value is always a
 * string, because that is what survives base64 encoding. The result was a
 * `value.toISOString is not a function` crash the moment anyone paged a list
 * sorted by a date, which is the default sort on every list we have.
 *
 * Comparing through `sql` leaves the parameter untyped, and PostgreSQL infers
 * it from the column it is compared against — which is exactly the behaviour
 * wanted, and works for every column type without this function knowing them.
 */
function beyond(column: PgColumn, value: string, descending: boolean): SQL {
  return descending
    ? sql`${column} < ${castFor(column, value)}`
    : sql`${column} > ${castFor(column, value)}`;
}

/**
 * The bound value, cast to the column's own type.
 *
 * The type comes from the schema via `getSQLType()`, never from the request, so
 * interpolating it raw carries nothing a caller supplied. The VALUE stays a
 * bound parameter.
 */
function castFor(column: PgColumn, value: string): SQL {
  const columnType = column.getSQLType();
  return sql`CAST(${value} AS ${sql.raw(columnType)})`;
}

function resolveSortColumn(field: string, spec: ListQuerySpec): PgColumn {
  if (field.startsWith('cf.')) {
    // Sorting by a custom field is supported, but only for declared keys, and
    // it sorts as the declared type — sorting a number as text would order
    // 10 before 9.
    const key = field.slice(3);
    assertCustomField(key, spec, 'sort');
    return customFieldExpression(key, spec) as unknown as PgColumn;
  }

  const column = spec.columns[field];
  if (!column) {
    throw new ValidationError([
      {
        field: 'sort',
        code: 'unknown_sort_field',
        detail: `Cannot sort by "${field}".`,
      },
    ]);
  }
  return column;
}

function buildCondition(clause: FilterClause, spec: ListQuerySpec): SQL {
  if (clause.field.startsWith('cf.')) {
    const key = clause.field.slice(3);
    const target = resolveCustomFieldTarget(key, spec);
    // The declared type, mapped to what PostgreSQL calls it, so `in` on a
    // numeric custom field compares numbers rather than their spellings.
    const declared = spec.customFieldTypes?.[key];
    return applyOperator(clause, target, declared === 'boolean' ? 'boolean' : declared ?? 'text');
  }

  const column = requireColumn(clause.field, spec);
  return applyOperator(clause, sql`${column}`, column.getSQLType());
}

function requireColumn(field: string, spec: ListQuerySpec): PgColumn {
  const column = spec.columns[field];
  if (!column) {
    throw new ValidationError([
      {
        field: 'filter',
        code: 'unknown_filter_field',
        detail: `Cannot filter by "${field}".`,
      },
    ]);
  }
  return column;
}

function resolveCustomFieldTarget(key: string, spec: ListQuerySpec): SQL {
  assertCustomField(key, spec, 'filter');
  return customFieldExpression(key, spec);
}

function assertCustomField(
  key: string,
  spec: ListQuerySpec,
  where: 'filter' | 'sort',
): void {
  if (!spec.customFields || !spec.customFieldTypes?.[key]) {
    throw new ValidationError([
      {
        field: where,
        code: 'unknown_custom_field',
        detail: `Unknown custom field "cf.${key}".`,
      },
    ]);
  }
}

/**
 * `custom_fields ->> 'key'`, cast to the declared type.
 *
 * The cast is what makes `cf.employee_count:gte:50` behave like a number
 * comparison instead of a string one. The key is validated against the
 * definition table before it reaches here and is constrained by
 * `chk_custom_field_key` to `[a-z][a-z0-9_]*`, so it cannot carry a quote.
 */
function customFieldExpression(key: string, spec: ListQuerySpec): SQL {
  const jsonb = spec.customFields!;
  const type = spec.customFieldTypes![key]!;
  const extracted = sql`(${jsonb} ->> ${key})`;

  switch (type) {
    case 'numeric':
      return sql`${extracted}::numeric`;
    case 'boolean':
      return sql`${extracted}::boolean`;
    case 'date':
      return sql`${extracted}::date`;
    case 'text':
    default:
      return extracted;
  }
}

/**
 * `columnType` is the SQL type of what is being compared, taken from the schema
 * (or from a custom field's declaration) and never from the request.
 *
 * It exists for `in` and `nin`. Everything else can leave the bound value
 * untyped and let PostgreSQL infer it from the column, but an array parameter
 * arrives as `text[]`, and `uuid = ANY(text[])` is not an operator that exists —
 * it fails with 42809. Filtering `owner_id:in:...` on any list in the system
 * was therefore an error rather than a result, which is exactly the kind of
 * defect one shared implementation is supposed to prevent.
 */
function applyOperator(
  clause: FilterClause,
  target: SQL,
  columnType: string,
): SQL {
  const { operator, value } = clause;

  switch (operator) {
    case 'eq':
      return sql`${target} = ${value}`;
    case 'ne':
      return sql`${target} <> ${value}`;
    case 'gt':
      return sql`${target} > ${value}`;
    case 'gte':
      return sql`${target} >= ${value}`;
    case 'lt':
      return sql`${target} < ${value}`;
    case 'lte':
      return sql`${target} <= ${value}`;
    case 'null':
      return sql`${target} IS NULL`;
    case 'nnull':
      return sql`${target} IS NOT NULL`;
    case 'like':
      // Caller-supplied wildcards are not honoured: the value is escaped and
      // wrapped, so a filter cannot turn into a leading-wildcard scan that
      // ignores every index on the column.
      return sql`${target} ILIKE ${`%${escapeLike(value)}%`}`;
    case 'in':
    case 'nin': {
      const values = value.split('|').filter((item) => item !== '');
      if (values.length === 0) {
        throw new ValidationError([
          {
            field: 'filter',
            code: 'missing_value',
            detail: `Operator "${operator}" on "${clause.field}" needs at least one value.`,
          },
        ]);
      }
      // `ARRAY[$1, $2, ...]::<type>[]`, built one placeholder per value.
      //
      // Two things this shape gets right that the obvious one does not. Passing
      // the JS array straight into the template makes Drizzle expand it into a
      // record — `(a, b)` — and `CAST(record AS uuid[])` is not a cast that
      // exists (42846). And leaving the array untyped makes it `text[]`, so
      // `uuid = ANY(text[])` fails as a missing operator (42809): `owner_id:in:`
      // was an error on every list in the system rather than a result.
      //
      // The type comes from the schema via `getSQLType()`, never from the
      // request, so interpolating it raw carries nothing a caller supplied.
      const array = sql`ARRAY[${sql.join(
        values.map((item) => sql`${item}`),
        sql`, `,
      )}]::${sql.raw(columnType)}[]`;
      return operator === 'in'
        ? sql`${target} = ANY(${array})`
        : sql`NOT (${target} = ANY(${array}))`;
    }
  }
}

function escapeLike(value: string): string {
  return value.replace(/[\\%_]/g, (match) => `\\${match}`);
}

/**
 * Trims the extra row and produces the next cursor.
 *
 * Returning `nextCursor: null` rather than an empty string makes "no more
 * pages" explicit in the payload instead of something the client infers from a
 * short page — which would be wrong on the exact-multiple boundary.
 */
export function paginate<T extends Record<string, unknown>>(
  rows: T[],
  plan: ListQueryPlan,
  sortKeyOf: (row: T) => unknown,
  idOf: (row: T) => string,
): { items: T[]; nextCursor: string | null } {
  const hasMore = rows.length > plan.pageSize;
  const items = hasMore ? rows.slice(0, plan.pageSize) : rows;
  const last = items.at(-1);

  return {
    items,
    nextCursor:
      hasMore && last ? encodeCursor(sortKeyOf(last), idOf(last)) : null,
  };
}
