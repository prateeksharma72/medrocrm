import { describe, expect, it } from 'vitest';
import { pgTable, text, timestamp, uuid, jsonb } from 'drizzle-orm/pg-core';
import { ValidationError } from '../errors/problem.js';
import { PgDialect } from 'drizzle-orm/pg-core';
import {
  buildListQuery,
  decodeCursor,
  encodeCursor,
  paginate,
  parseFilter,
  parseSort,
  type ListQuerySpec,
} from './list-query.js';

/**
 * The shared list contract (TAD 2.9).
 *
 * The behaviour worth testing here is what the DSL does with input it does not
 * recognise. An ignored filter returns MORE rows than the caller asked for,
 * which is a confidentiality bug rather than a usability one — so "unknown
 * field is an error" is the property most of these assert.
 */
const probe = pgTable('probe', {
  id: uuid('id').primaryKey(),
  status: text('status').notNull(),
  ownerId: uuid('owner_id'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull(),
  customFields: jsonb('custom_fields').notNull(),
});

/** Renders a built SQL fragment, so a test can assert on what will be sent. */
const dialect = new PgDialect();
const toSql = (fragment: Parameters<PgDialect['sqlToQuery']>[0]) =>
  dialect.sqlToQuery(fragment);

const spec: ListQuerySpec = {
  columns: {
    status: probe.status,
    created_at: probe.createdAt,
    owner_id: probe.ownerId,
  },
  customFields: probe.customFields,
  customFieldTypes: { employee_count: 'numeric', region: 'text' },
  tiebreaker: probe.id,
  defaultSort: { field: 'created_at', direction: 'desc' },
};

describe('filter DSL', () => {
  it('TAD 2.9: parses field:operator:value triples', () => {
    expect(parseFilter('status:eq:new,score:gte:60')).toEqual([
      { field: 'status', operator: 'eq', value: 'new' },
      { field: 'score', operator: 'gte', value: '60' },
    ]);
  });

  it('TAD 2.9: keeps colons inside a value', () => {
    // A URL or a timestamp would otherwise be unfilterable.
    expect(parseFilter('website:eq:https://medro.dev')).toEqual([
      { field: 'website', operator: 'eq', value: 'https://medro.dev' },
    ]);
  });

  it('TAD 2.9: rejects an unknown operator instead of ignoring the clause', () => {
    expect(() => parseFilter('status:matches:new')).toThrow(ValidationError);
  });

  it('TAD 2.9: rejects a clause with no value, except null and nnull', () => {
    expect(() => parseFilter('status:eq:')).toThrow(ValidationError);
    expect(parseFilter('closed_at:null:')).toEqual([
      { field: 'closed_at', operator: 'null', value: '' },
    ]);
  });

  it('TAD 2.9: an empty filter is not an error', () => {
    expect(parseFilter(undefined)).toEqual([]);
    expect(parseFilter('')).toEqual([]);
  });

  it('TAD 2.9: -field means descending', () => {
    const fallback = { field: 'id', direction: 'asc' } as const;
    expect(parseSort('-created_at', fallback)).toEqual({
      field: 'created_at',
      direction: 'desc',
    });
    expect(parseSort('name', fallback)).toEqual({
      field: 'name',
      direction: 'asc',
    });
    expect(parseSort(undefined, fallback)).toEqual(fallback);
  });
});

describe('buildListQuery', () => {
  it('TAD 2.9: refuses to filter by a field the module did not declare', () => {
    // Silently dropping it would widen the result set, which is the wrong
    // direction to fail in.
    expect(() =>
      buildListQuery({ filter: 'secret_margin:eq:10' }, spec, undefined),
    ).toThrow(ValidationError);
  });

  it('TAD 2.9: refuses to sort by an undeclared field', () => {
    expect(() => buildListQuery({ sort: 'secret_margin' }, spec, undefined)).toThrow(
      ValidationError,
    );
  });

  it('FR-12.4: filters on a declared custom field as cf.<key>', () => {
    const plan = buildListQuery(
      { filter: 'cf.employee_count:gte:50' },
      spec,
      undefined,
    );
    expect(plan.where).toBeDefined();
  });

  it('FR-12.4: refuses an undeclared custom field', () => {
    expect(() =>
      buildListQuery({ filter: 'cf.made_up:eq:1' }, spec, undefined),
    ).toThrow(ValidationError);
  });

  it('NFR-01: requests one row more than the page size, to detect a next page', () => {
    // Cheaper than a second COUNT over the same predicate.
    const plan = buildListQuery({ limit: 25 }, spec, undefined);
    expect(plan.pageSize).toBe(25);
    expect(plan.limit).toBe(26);
  });

  it('NFR-01: caps the page size so one request cannot ask for everything', () => {
    const plan = buildListQuery({ limit: 100_000 }, spec, undefined);
    expect(plan.pageSize).toBe(200);
  });

  it('NFR-01: orders by the sort column and then the tiebreaker', () => {
    // Without a unique tiebreaker a keyset cursor on a non-unique column skips
    // or repeats rows that share a value.
    const plan = buildListQuery({}, spec, undefined);
    expect(plan.orderBy).toHaveLength(2);
  });

  it('composes the ACL predicate with the filters', () => {
    const plan = buildListQuery({ filter: 'status:eq:new' }, spec, undefined);
    expect(plan.where).toBeDefined();
  });
});

describe('cursor', () => {
  it('round-trips a sort value and a tiebreaker', () => {
    const cursor = encodeCursor(new Date('2026-03-01T10:00:00Z'), 'abc');
    expect(decodeCursor(cursor)).toEqual(['2026-03-01T10:00:00.000Z', 'abc']);
  });

  it('round-trips a null sort value', () => {
    expect(decodeCursor(encodeCursor(null, 'abc'))).toEqual([null, 'abc']);
  });

  it('rejects a malformed cursor rather than silently starting from the top', () => {
    // Starting over would repeat a page the caller has already seen.
    expect(() => decodeCursor('not-a-cursor')).toThrow(ValidationError);
  });

  it('is opaque, so a client cannot depend on the sort column', () => {
    const cursor = encodeCursor('2026-03-01', 'abc');
    expect(cursor).not.toContain('2026-03-01');
  });
});

describe('paginate', () => {
  const plan = buildListQuery({ limit: 2 }, spec, undefined);

  it('trims the probe row and returns a next cursor', () => {
    const rows = [
      { id: 'a', createdAt: '3' },
      { id: 'b', createdAt: '2' },
      { id: 'c', createdAt: '1' },
    ];
    const page = paginate(rows, plan, (row) => row.createdAt, (row) => row.id);

    expect(page.items.map((row) => row.id)).toEqual(['a', 'b']);
    expect(page.nextCursor).not.toBeNull();
  });

  it('returns a null cursor on the last page', () => {
    // Explicit, rather than something the client infers from a short page —
    // which would be wrong on the exact-multiple boundary.
    const rows = [{ id: 'a', createdAt: '3' }];
    const page = paginate(rows, plan, (row) => row.createdAt, (row) => row.id);

    expect(page.items).toHaveLength(1);
    expect(page.nextCursor).toBeNull();
  });

  it('returns a null cursor when the page is exactly full', () => {
    const rows = [
      { id: 'a', createdAt: '2' },
      { id: 'b', createdAt: '1' },
    ];
    const page = paginate(rows, plan, (row) => row.createdAt, (row) => row.id);

    expect(page.items).toHaveLength(2);
    expect(page.nextCursor).toBeNull();
  });
});

describe('the `in` operator', () => {
  it('casts an `in` list to the column type, so a uuid column is filterable', () => {
    // `uuid = ANY(text[])` is not an operator PostgreSQL has (42809), so an
    // uncast array made `owner_id:in:...` an error on every list in the system
    // rather than a result. The cast comes from the schema, never the request.
    const plan = buildListQuery(
      {
        filter:
          'owner_id:in:01900000-0000-7000-8000-000000000001|01900000-0000-7000-8000-000000000002',
      },
      spec,
      undefined,
    );

    const { sql: text } = toSql(plan.where!);
    expect(text).toContain('uuid[]');
  });

  it('casts an `in` list on a text column to text[]', () => {
    const plan = buildListQuery({ filter: 'status:in:new|working' }, spec, undefined);
    const { sql: text } = toSql(plan.where!);
    expect(text).toContain('text[]');
  });

  it('casts an `in` list on a numeric custom field to numeric[]', () => {
    const plan = buildListQuery(
      { filter: 'cf.employee_count:in:50|100' },
      spec,
      undefined,
    );
    const { sql: text } = toSql(plan.where!);
    expect(text).toContain('numeric[]');
  });
});
