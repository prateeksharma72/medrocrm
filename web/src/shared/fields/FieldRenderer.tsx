import { Checkbox, CurrencyInput, DatePicker, FormField, Input, MultiSelect, Select } from '@medro/design-system';
import { useQuery } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import { Controller, type Control, type FieldValues, type Path } from 'react-hook-form';
import { fieldDefinitionsQuery, optionsOf, type FieldDefinition } from './definitions';

interface FieldRendererProps<T extends FieldValues> {
  readonly definition: FieldDefinition;
  readonly control: Control<T>;
  /** Where custom fields live in the form values; `customFields` matches the record payloads. */
  readonly prefix?: string;
}

/** Renders one custom field from its definition; the control follows the field type. */
export function FieldRenderer<T extends FieldValues>({ definition, control, prefix = 'customFields' }: FieldRendererProps<T>) {
  const name = `${prefix}.${definition.key}` as Path<T>;
  const disabled = definition.readOnly;

  return (
    <Controller
      control={control}
      name={name}
      render={({ field, fieldState }) => {
        let input: ReactNode;
        switch (definition.fieldType) {
          case 'number':
            input = (
              <Input
                type="number"
                inputMode="decimal"
                className="tabular"
                disabled={disabled}
                value={field.value ?? ''}
                onBlur={field.onBlur}
                onChange={(event) => field.onChange(event.target.value === '' ? undefined : Number(event.target.value))}
              />
            );
            break;
          case 'currency':
            input = (
              <CurrencyInput
                currency={definition.config?.currency ?? 'INR'}
                disabled={disabled}
                value={field.value ?? null}
                onChange={(value) => field.onChange(value ?? undefined)}
              />
            );
            break;
          case 'checkbox':
            return (
              <label className="flex items-center gap-2 text-md text-fg">
                <Checkbox disabled={disabled} checked={Boolean(field.value)} onCheckedChange={(checked) => field.onChange(checked === true)} />
                {definition.label}
              </label>
            );
          case 'date':
            input = <DatePicker disabled={disabled} value={field.value ?? null} onChange={(value) => field.onChange(value ?? undefined)} />;
            break;
          case 'picklist':
            input = <Select disabled={disabled} value={field.value ?? ''} onValueChange={(value) => field.onChange(value || undefined)} options={optionsOf(definition)} />;
            break;
          case 'multi_picklist':
            input = <MultiSelect disabled={disabled} value={field.value ?? []} onChange={field.onChange} options={optionsOf(definition)} />;
            break;
          case 'url':
            input = <Input type="url" disabled={disabled} name={field.name} ref={field.ref} onBlur={field.onBlur} onChange={field.onChange} value={field.value ?? ''} />;
            break;
          default:
            input = <Input disabled={disabled} name={field.name} ref={field.ref} onBlur={field.onBlur} onChange={field.onChange} value={field.value ?? ''} />;
        }

        return (
          <FormField
            label={definition.label}
            required={definition.required && !disabled}
            {...(definition.helpText ? { help: definition.helpText } : {})}
            {...(fieldState.error?.message ? { error: fieldState.error.message } : {})}
          >
            {input}
          </FormField>
        );
      }}
    />
  );
}

interface FormRendererProps<T extends FieldValues> {
  readonly objectType: string;
  readonly control: Control<T>;
  readonly prefix?: string;
}

/**
 * Renders every custom field an object has, in admin-defined order.
 *
 * There is no layouts table, so the layout is the definitions' `position` in a
 * two-column grid; a field an admin adds appears with no deployment (FR-12.4).
 */
export function FormRenderer<T extends FieldValues>({ objectType, control, prefix }: FormRendererProps<T>) {
  const { data: definitions = [] } = useQuery(fieldDefinitionsQuery(objectType));
  if (definitions.length === 0) return null;
  return (
    <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
      {definitions.map((definition) => (
        <FieldRenderer key={definition.id} definition={definition} control={control} {...(prefix ? { prefix } : {})} />
      ))}
    </div>
  );
}
