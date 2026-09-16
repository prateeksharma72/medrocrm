import { Plus, Search, X } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { Button } from '../primitives/Button.js';
import { Icon } from '../primitives/Icon.js';
import { Input } from '../primitives/Input.js';
import { MultiSelect, Select, type Option } from '../primitives/Select.js';
import { Popover, PopoverContent, PopoverTrigger } from '../primitives/Tooltip.js';
import { cn } from '../utils/cn.js';

/**
 * FilterBar (TAD 4.3): chips that edit the API's filter DSL (TAD 2.9).
 *
 *   ?filter=status:in:new|working,score:gte:60,owner_id:eq:$me
 *
 * The chip set IS the query string: `parseFilterDsl` and `serializeFilterDsl`
 * round-trip exactly, so the URL stays the source of truth (TAD 4.5) and a
 * shared link reproduces the same list.
 */
export const FILTER_OPERATORS = ['eq', 'ne', 'gt', 'gte', 'lt', 'lte', 'in', 'nin', 'like', 'null', 'nnull'] as const;
export type FilterOperator = (typeof FILTER_OPERATORS)[number];

export interface FilterClause {
  readonly field: string;
  readonly operator: FilterOperator;
  readonly value: string;
}

export type FilterFieldType = 'text' | 'number' | 'date' | 'enum' | 'user' | 'boolean';

export interface FilterField {
  readonly key: string;
  readonly label: string;
  readonly type: FilterFieldType;
  /** For enum/user fields. */
  readonly options?: readonly Option[];
}

const OPERATORS_FOR: Record<FilterFieldType, readonly FilterOperator[]> = {
  text: ['like', 'eq', 'ne', 'null', 'nnull'],
  number: ['gte', 'lte', 'eq', 'gt', 'lt', 'null', 'nnull'],
  date: ['gte', 'lte', 'eq', 'null', 'nnull'],
  enum: ['in', 'nin', 'null', 'nnull'],
  user: ['in', 'nin', 'null', 'nnull'],
  boolean: ['eq'],
};

export const OPERATOR_LABEL: Record<FilterOperator, string> = {
  eq: 'is',
  ne: 'is not',
  gt: '>',
  gte: '≥',
  lt: '<',
  lte: '≤',
  in: 'is any of',
  nin: 'is none of',
  like: 'contains',
  null: 'is empty',
  nnull: 'is not empty',
};

const VALUELESS: readonly FilterOperator[] = ['null', 'nnull'];

export function parseFilterDsl(raw: string | null | undefined): FilterClause[] {
  if (!raw) return [];
  return raw
    .split(',')
    .map((part) => part.trim())
    .filter(Boolean)
    .map((part) => {
      const [field = '', operator = 'eq', ...rest] = part.split(':');
      return { field, operator: operator as FilterOperator, value: rest.join(':') };
    })
    .filter((clause) => clause.field && FILTER_OPERATORS.includes(clause.operator));
}

export function serializeFilterDsl(clauses: readonly FilterClause[]): string {
  return clauses
    .map((clause) =>
      VALUELESS.includes(clause.operator)
        ? `${clause.field}:${clause.operator}`
        : `${clause.field}:${clause.operator}:${clause.value.replace(/,/g, ' ')}`,
    )
    .join(',');
}

/** A dropdown for the one field people reach for constantly, beside the chips. */
const ALL = '__all';

export interface QuickFilter {
  readonly key: string;
  readonly label: string;
  readonly options: readonly Option[];
  readonly value?: string | undefined;
  readonly onChange: (value: string | undefined) => void;
}

export interface FilterBarProps {
  readonly fields: readonly FilterField[];
  readonly value: string;
  readonly onChange: (dsl: string) => void;
  /** Free-text search, rendered as the leading pill. */
  readonly search?: { value: string; onChange: (value: string) => void; placeholder?: string; label: string } | undefined;
  /** The two or three filters a list is usually narrowed by. */
  readonly quick?: readonly QuickFilter[] | undefined;
  /** Extra controls on the right (date range, density, column picker). */
  readonly trailing?: ReactNode;
  readonly className?: string;
}

/** A clause the API will accept: `null`/`nnull` take no value, every other operator needs one. */
export function isCompleteClause(clause: FilterClause): boolean {
  return VALUELESS.includes(clause.operator) || clause.value.trim() !== '';
}

export function FilterBar({ fields, value, onChange, search, quick, trailing, className }: FilterBarProps) {
  // The URL holds only complete clauses — the server rejects `status:in:` with
  // `missing_value`. A chip the user has added but not filled in yet is a local
  // draft until it has a value.
  const [drafts, setDrafts] = useState<FilterClause[]>([]);
  const committed = parseFilterDsl(value);
  const clauses = [...committed, ...drafts];

  const update = (next: FilterClause[]) => {
    onChange(serializeFilterDsl(next.filter(isCompleteClause)));
    setDrafts(next.filter((clause) => !isCompleteClause(clause)));
  };

  return (
    <div className={cn('glass-1 flex flex-wrap items-center gap-2 p-2', className)} role="group" aria-label="Filters">
      {search ? (
        <div className="relative min-w-0 flex-1 basis-56">
          <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-fg-muted" aria-hidden />
          <Input
            value={search.value}
            aria-label={search.label}
            {...(search.placeholder ? { placeholder: search.placeholder } : {})}
            onChange={(event) => search.onChange(event.target.value)}
            className="h-9 rounded-full pl-9"
          />
        </div>
      ) : null}
      {(quick ?? []).map((filter) => (
        <Select
          key={filter.key}
          value={filter.value ?? ALL}
          onValueChange={(next) => filter.onChange(next === ALL ? undefined : next)}
          aria-label={filter.label}
          className="h-9 w-auto min-w-36 rounded-full"
          options={[{ value: ALL, label: filter.label }, ...filter.options]}
        />
      ))}
      {clauses.map((clause, index) => {
        const field = fields.find((f) => f.key === clause.field);
        return (
          <FilterChip
            key={`${clause.field}-${index}`}
            clause={clause}
            field={field}
            onChange={(next) => update(clauses.map((c, i) => (i === index ? next : c)))}
            onRemove={() => update(clauses.filter((_, i) => i !== index))}
          />
        );
      })}
      <AddFilter
        fields={fields}
        onAdd={(field) => {
          const operator = OPERATORS_FOR[field.type][0] ?? 'eq';
          update([...clauses, { field: field.key, operator, value: field.type === 'boolean' ? 'true' : '' }]);
        }}
      />
      {clauses.length ? (
        <Button
          variant="ghost"
          size="sm"
          onClick={() => {
            setDrafts([]);
            onChange('');
          }}
        >
          Clear
        </Button>
      ) : null}
      {trailing ? <div className="ml-auto flex items-center gap-1.5">{trailing}</div> : null}
    </div>
  );
}

function valueSummary(clause: FilterClause, field: FilterField | undefined): string {
  if (VALUELESS.includes(clause.operator)) return '';
  if (!clause.value) return '…';
  if (field?.options) {
    const labels = clause.value
      .split('|')
      .map((v) => field.options?.find((o) => o.value === v)?.label ?? v);
    return labels.length > 2 ? `${labels.slice(0, 2).join(', ')} +${labels.length - 2}` : labels.join(', ');
  }
  return clause.value;
}

function FilterChip({
  clause,
  field,
  onChange,
  onRemove,
}: {
  clause: FilterClause;
  field: FilterField | undefined;
  onChange: (clause: FilterClause) => void;
  onRemove: () => void;
}) {
  const [open, setOpen] = useState(!clause.value && !VALUELESS.includes(clause.operator) && field?.type !== 'boolean');
  const label = field?.label ?? clause.field;
  const type = field?.type ?? 'text';

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <div className="glass-flat inline-flex h-8 items-center overflow-hidden rounded-full text-sm">
        <PopoverTrigger asChild>
          <button type="button" className="flex h-full items-center gap-1 px-2 hover:bg-hover">
            <span className="text-fg-muted">{label}</span>
            <span className="text-fg-secondary">{OPERATOR_LABEL[clause.operator]}</span>
            <span className="max-w-48 truncate font-medium text-fg">{valueSummary(clause, field)}</span>
          </button>
        </PopoverTrigger>
        <button
          type="button"
          aria-label={`Remove ${label} filter`}
          onClick={onRemove}
          className="flex h-full items-center border-l border-line px-1 text-fg-muted hover:bg-hover hover:text-fg"
        >
          <Icon icon={X} className="size-3" />
        </button>
      </div>
      <PopoverContent className="w-72 p-3">
        <div className="flex flex-col gap-2">
          <Select
            aria-label="Operator"
            value={clause.operator}
            onValueChange={(operator) => onChange({ ...clause, operator: operator as FilterOperator })}
            options={OPERATORS_FOR[type].map((op) => ({ value: op, label: OPERATOR_LABEL[op] }))}
          />
          {VALUELESS.includes(clause.operator) ? null : type === 'enum' || type === 'user' ? (
            <MultiSelect
              aria-label={`${label} values`}
              value={clause.value ? clause.value.split('|') : []}
              onChange={(values) => onChange({ ...clause, value: values.join('|') })}
              options={field?.options ?? []}
            />
          ) : type === 'boolean' ? (
            <Select
              aria-label={label}
              value={clause.value || 'true'}
              onValueChange={(v) => onChange({ ...clause, value: v })}
              options={[
                { value: 'true', label: 'Yes' },
                { value: 'false', label: 'No' },
              ]}
            />
          ) : (
            <Input
              aria-label={`${label} value`}
              type={type === 'number' ? 'number' : type === 'date' ? 'date' : 'text'}
              defaultValue={clause.value}
              onKeyDown={(event) => {
                if (event.key === 'Enter') {
                  onChange({ ...clause, value: (event.target as HTMLInputElement).value });
                  setOpen(false);
                }
              }}
              onBlur={(event) => onChange({ ...clause, value: event.target.value })}
            />
          )}
        </div>
      </PopoverContent>
    </Popover>
  );
}

function AddFilter({ fields, onAdd }: { fields: readonly FilterField[]; onAdd: (field: FilterField) => void }) {
  const [open, setOpen] = useState(false);
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button variant="ghost" size="sm" leadingIcon={Plus}>
          Filter
        </Button>
      </PopoverTrigger>
      <PopoverContent className="w-56 p-1">
        <ul className="flex flex-col" aria-label="Filter by">
          {fields.map((field) => (
            <li key={field.key}>
              <button
                type="button"
                className="flex h-8 w-full items-center rounded-sm px-2 text-left text-base hover:bg-hover"
                onClick={() => {
                  onAdd(field);
                  setOpen(false);
                }}
              >
                {field.label}
              </button>
            </li>
          ))}
        </ul>
      </PopoverContent>
    </Popover>
  );
}
