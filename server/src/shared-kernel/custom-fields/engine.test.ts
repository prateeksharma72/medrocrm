import { describe, expect, it } from 'vitest';
import { ValidationError } from '../errors/problem.js';
import {
  sqlTypeFor,
  validateCustomFields,
  type CustomFieldDefinition,
} from './engine.js';

/**
 * FR-12.4 — custom fields per object, validated as strictly as real columns.
 *
 * ADR-02 stores them in JSONB, which means PostgreSQL cannot type-check them.
 * These tests are the replacement for that lost guarantee, so they focus on the
 * ways a JSONB column silently accepts nonsense.
 */
const text = (
  key: string,
  overrides: Partial<CustomFieldDefinition> = {},
): CustomFieldDefinition => ({
  key,
  label: key,
  fieldType: 'text',
  required: false,
  config: {},
  ...overrides,
});

describe('custom field engine', () => {
  it('FR-12.4: accepts a value matching its declared type', () => {
    const definitions = [text('region')];
    expect(validateCustomFields({ region: 'APAC' }, definitions)).toEqual({
      region: 'APAC',
    });
  });

  it('FR-12.4: rejects an unknown key rather than storing it', () => {
    // The important one. JSONB would happily store `emplyee_count`, no filter
    // would ever match it, and the loss would surface weeks later as a wrong
    // report rather than as an error at the point of the typo.
    expect(() => validateCustomFields({ nope: 'x' }, [text('region')])).toThrow(
      ValidationError,
    );
  });

  it('FR-12.4: reports the field as cf.<key> so the SPA can attach the error', () => {
    try {
      validateCustomFields({ region: 42 }, [text('region')]);
      expect.unreachable('should have thrown');
    } catch (error) {
      expect(error).toBeInstanceOf(ValidationError);
      expect((error as ValidationError).fieldErrors?.[0]?.field).toBe('cf.region');
    }
  });

  it('FR-12.4: a required field must be present', () => {
    const definitions = [text('region', { required: true })];
    expect(() => validateCustomFields({}, definitions)).toThrow(ValidationError);
  });

  it('FR-12.4: an optional field left out is omitted, not stored as null', () => {
    // A JSONB null is a value: `cf.region:null:` would match records that never
    // had the field, which is a different question from "region is unset".
    const result = validateCustomFields({}, [text('region')]);
    expect(result).toEqual({});
    expect('region' in result).toBe(false);
  });

  it('FR-12.4: a number field rejects a numeric string', () => {
    const definitions: CustomFieldDefinition[] = [
      text('employee_count', { fieldType: 'number' }),
    ];
    expect(() =>
      validateCustomFields({ employee_count: '50' }, definitions),
    ).toThrow(ValidationError);
    expect(validateCustomFields({ employee_count: 50 }, definitions)).toEqual({
      employee_count: 50,
    });
  });

  it('FR-12.4: a number field honours its configured range', () => {
    const definitions: CustomFieldDefinition[] = [
      text('score', { fieldType: 'number', config: { min: 0, max: 100 } }),
    ];
    expect(() => validateCustomFields({ score: 101 }, definitions)).toThrow(
      ValidationError,
    );
    expect(validateCustomFields({ score: 100 }, definitions)).toEqual({
      score: 100,
    });
  });

  it('FR-12.4: a picklist accepts only its configured values', () => {
    const definitions: CustomFieldDefinition[] = [
      text('industry', {
        fieldType: 'picklist',
        config: { options: ['bfsi', 'retail'] },
      }),
    ];
    expect(validateCustomFields({ industry: 'bfsi' }, definitions)).toEqual({
      industry: 'bfsi',
    });
    expect(() =>
      validateCustomFields({ industry: 'mining' }, definitions),
    ).toThrow(ValidationError);
  });

  it('FR-12.4: a picklist with no values configured accepts nothing', () => {
    // Deliberate. Accepting anything would silently defeat the point of the
    // field being a picklist at all.
    const definitions: CustomFieldDefinition[] = [
      text('industry', { fieldType: 'picklist', config: { options: [] } }),
    ];
    expect(() =>
      validateCustomFields({ industry: 'anything' }, definitions),
    ).toThrow(ValidationError);
  });

  it('FR-12.4: a multi-picklist rejects duplicates', () => {
    const definitions: CustomFieldDefinition[] = [
      text('services', {
        fieldType: 'multi_picklist',
        config: { options: ['ai_ml', 'web_dev'] },
      }),
    ];
    expect(() =>
      validateCustomFields({ services: ['ai_ml', 'ai_ml'] }, definitions),
    ).toThrow(ValidationError);
  });

  it('FR-12.4: a date field takes a calendar day, not a timestamp', () => {
    // A time component would make the value shift across timezones, and a
    // custom date field means a day (TAD 3.1, NFR-13).
    const definitions: CustomFieldDefinition[] = [
      text('renewal_on', { fieldType: 'date' }),
    ];
    expect(validateCustomFields({ renewal_on: '2026-03-01' }, definitions)).toEqual(
      { renewal_on: '2026-03-01' },
    );
    expect(() =>
      validateCustomFields({ renewal_on: '2026-03-01T10:00:00Z' }, definitions),
    ).toThrow(ValidationError);
  });

  it('FR-12.4: a url field rejects a javascript: scheme', () => {
    // Stored XSS the moment the SPA renders it as a link (NFR-04).
    const definitions: CustomFieldDefinition[] = [
      text('website', { fieldType: 'url' }),
    ];
    expect(() =>
      validateCustomFields({ website: 'javascript:alert(1)' }, definitions),
    ).toThrow(ValidationError);
    expect(
      validateCustomFields({ website: 'https://medro.dev' }, definitions),
    ).toEqual({ website: 'https://medro.dev' });
  });

  it('FR-12.4: a checkbox rejects a truthy string', () => {
    const definitions: CustomFieldDefinition[] = [
      text('is_partner', { fieldType: 'checkbox' }),
    ];
    expect(() =>
      validateCustomFields({ is_partner: 'true' }, definitions),
    ).toThrow(ValidationError);
    expect(validateCustomFields({ is_partner: true }, definitions)).toEqual({
      is_partner: true,
    });
  });

  it('FR-12.4: a currency field rejects a third decimal place', () => {
    // `numeric(18,2)` would round it silently into a figure nobody typed.
    const definitions: CustomFieldDefinition[] = [
      text('budget', { fieldType: 'currency' }),
    ];
    expect(() => validateCustomFields({ budget: 10.005 }, definitions)).toThrow(
      ValidationError,
    );
    expect(validateCustomFields({ budget: 10.5 }, definitions)).toEqual({
      budget: 10.5,
    });
  });

  it('FR-12.4: a lookup must be a record id', () => {
    const definitions: CustomFieldDefinition[] = [
      text('primary_account', { fieldType: 'lookup' }),
    ];
    expect(() =>
      validateCustomFields({ primary_account: 'acme' }, definitions),
    ).toThrow(ValidationError);
  });

  it('FR-12.4: maps each type to the SQL type the filter DSL compares with', () => {
    // `cf.employee_count:gte:9` must not order 10 before 9.
    expect(sqlTypeFor('number')).toBe('numeric');
    expect(sqlTypeFor('currency')).toBe('numeric');
    expect(sqlTypeFor('checkbox')).toBe('boolean');
    expect(sqlTypeFor('date')).toBe('date');
    expect(sqlTypeFor('text')).toBe('text');
    expect(sqlTypeFor('picklist')).toBe('text');
  });
});
