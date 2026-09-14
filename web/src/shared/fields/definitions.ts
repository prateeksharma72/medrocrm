import { queryOptions } from '@tanstack/react-query';
import { z, type ZodTypeAny } from 'zod';
import { api } from '../api/client';

/**
 * Custom field definitions as the server hands them to forms (FR-12.4), with the
 * caller's field mask already applied (FR-01.4): hidden fields never arrive.
 */
export type FieldType = 'text' | 'number' | 'currency' | 'date' | 'picklist' | 'multi_picklist' | 'checkbox' | 'url' | 'lookup';

export interface FieldConfig {
  readonly min?: number;
  readonly max?: number;
  readonly maxLength?: number;
  readonly currency?: string;
  readonly options?: ReadonlyArray<{ value: string; label: string } | string>;
}

export interface FieldDefinition {
  readonly id: string;
  readonly objectType: string;
  readonly key: string;
  readonly label: string;
  readonly fieldType: FieldType;
  readonly required: boolean;
  readonly config: FieldConfig | null;
  readonly position: number;
  readonly helpText: string | null;
  readonly readOnly: boolean;
}

export const fieldDefinitionsQuery = (objectType: string) =>
  queryOptions({
    queryKey: ['fields', objectType],
    queryFn: async () => (await api.get('/api/v1/fields', { query: { objectType } })) as FieldDefinition[],
    // Definitions change only when an admin edits them.
    staleTime: 5 * 60_000,
  });

export function optionsOf(definition: FieldDefinition): Array<{ value: string; label: string }> {
  return (definition.config?.options ?? []).map((option) => (typeof option === 'string' ? { value: option, label: option } : option));
}

/**
 * Builds the Zod schema for a set of definitions at runtime.
 *
 * It mirrors the server's custom-field engine closely enough to catch mistakes
 * before the round trip; the server still validates, and its field errors are
 * mapped back onto the form. Read-only fields are left out: they are never sent.
 */
export function schemaFor(definitions: readonly FieldDefinition[]): z.ZodObject<Record<string, ZodTypeAny>> {
  const shape: Record<string, ZodTypeAny> = {};
  for (const definition of definitions) {
    if (!definition.readOnly) shape[definition.key] = fieldSchema(definition);
  }
  return z.object(shape);
}

export function fieldSchema(definition: FieldDefinition): ZodTypeAny {
  const config = definition.config ?? {};
  let base: ZodTypeAny;

  switch (definition.fieldType) {
    case 'number':
    case 'currency': {
      let number = z.number({ invalid_type_error: 'Enter a number.' }).finite();
      if (config.min !== undefined) number = number.min(config.min);
      if (config.max !== undefined) number = number.max(config.max);
      base = number;
      break;
    }
    case 'checkbox':
      return z.boolean().optional();
    case 'date':
      base = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Enter a date.');
      break;
    case 'url':
      base = z.string().url('Enter a full URL, including https://');
      break;
    case 'picklist': {
      const values = optionsOf(definition).map((option) => option.value);
      base = values.length > 0 ? z.enum(values as [string, ...string[]]) : z.string();
      break;
    }
    case 'multi_picklist': {
      const values = optionsOf(definition).map((option) => option.value);
      const array = z.array(values.length > 0 ? z.enum(values as [string, ...string[]]) : z.string());
      return definition.required ? array.min(1, 'Choose at least one.') : array.optional();
    }
    case 'lookup':
      base = z.string().uuid();
      break;
    default:
      base = z.string().max(config.maxLength ?? 2000);
  }

  // An emptied input is "no value", not an empty string the server would reject.
  const blankToUndefined = (value: unknown) => (value === '' || value === null ? undefined : value);
  return definition.required
    ? z.preprocess(blankToUndefined, z.custom((value) => value !== undefined, `${definition.label} is required.`).pipe(base))
    : z.preprocess(blankToUndefined, base.optional());
}
