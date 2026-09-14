import * as RadixSelect from '@radix-ui/react-select';
import { Command } from 'cmdk';
import { Check, ChevronDown, Plus, X } from 'lucide-react';
import { forwardRef, useId, useMemo, useState, type ReactNode } from 'react';
import { cn } from '../utils/cn.js';
import { Icon, Spinner } from './Icon.js';
import { fieldBase } from './Input.js';
import { Popover, PopoverContent, PopoverTrigger } from './Tooltip.js';

export interface Option {
  readonly value: string;
  readonly label: string;
  readonly description?: string;
  readonly icon?: ReactNode;
  readonly disabled?: boolean;
}

// --- Select ----------------------------------------------------------------

export interface SelectProps {
  readonly value?: string | undefined;
  readonly onValueChange?: (value: string) => void;
  readonly options: readonly Option[];
  readonly placeholder?: string;
  readonly disabled?: boolean;
  readonly invalid?: boolean;
  readonly id?: string;
  readonly className?: string;
  readonly 'aria-label'?: string;
  readonly 'aria-labelledby'?: string;
}

export const Select = forwardRef<HTMLButtonElement, SelectProps>(function Select(
  { value, onValueChange, options, placeholder = 'Select…', disabled, invalid, id, className, ...aria },
  ref,
) {
  return (
    <RadixSelect.Root {...(value !== undefined ? { value } : {})} {...(onValueChange ? { onValueChange } : {})} {...(disabled ? { disabled } : {})}>
      <RadixSelect.Trigger
        ref={ref}
        id={id}
        aria-invalid={invalid || undefined}
        className={cn(fieldBase, 'flex h-control items-center justify-between gap-2 px-2.5 text-left data-[placeholder]:text-fg-muted', className)}
        {...aria}
      >
        <RadixSelect.Value placeholder={placeholder} />
        <RadixSelect.Icon>
          <Icon icon={ChevronDown} className="text-fg-muted" />
        </RadixSelect.Icon>
      </RadixSelect.Trigger>
      <RadixSelect.Portal>
        <RadixSelect.Content
          position="popper"
          sideOffset={4}
          className="z-dropdown max-h-80 min-w-[var(--radix-select-trigger-width)] animate-scale-in overflow-hidden rounded-lg border border-line bg-surface shadow-md"
        >
          <RadixSelect.Viewport className="p-1">
            {options.map((option) => (
              <RadixSelect.Item
                key={option.value}
                value={option.value}
                {...(option.disabled ? { disabled: true } : {})}
                className="relative flex h-8 cursor-default select-none items-center gap-2 rounded-sm pl-7 pr-2 text-base text-fg outline-none data-[disabled]:opacity-50 data-[highlighted]:bg-hover"
              >
                <RadixSelect.ItemIndicator className="absolute left-2 flex">
                  <Icon icon={Check} className="text-action" />
                </RadixSelect.ItemIndicator>
                {option.icon}
                <RadixSelect.ItemText>{option.label}</RadixSelect.ItemText>
              </RadixSelect.Item>
            ))}
          </RadixSelect.Viewport>
        </RadixSelect.Content>
      </RadixSelect.Portal>
    </RadixSelect.Root>
  );
});

// --- Combobox --------------------------------------------------------------

export interface ComboboxProps {
  readonly value: string | null;
  readonly onChange: (value: string | null, option: Option | null) => void;
  readonly options: readonly Option[];
  readonly placeholder?: string;
  readonly searchPlaceholder?: string;
  /** Async search: called as the user types; the caller updates `options`. */
  readonly onSearch?: (query: string) => void;
  readonly loading?: boolean;
  /** Offers "Create <query>" when nothing matches. */
  readonly onCreate?: (query: string) => void;
  readonly createLabel?: (query: string) => string;
  readonly emptyText?: string;
  readonly disabled?: boolean;
  readonly invalid?: boolean;
  readonly clearable?: boolean;
  readonly id?: string;
  readonly className?: string;
  readonly 'aria-label'?: string;
}

export function Combobox({
  value,
  onChange,
  options,
  placeholder = 'Select…',
  searchPlaceholder = 'Search…',
  onSearch,
  loading,
  onCreate,
  createLabel = (q) => `Create “${q}”`,
  emptyText = 'No matches',
  disabled,
  invalid,
  clearable,
  id,
  className,
  ...aria
}: ComboboxProps) {
  const [open, setOpen] = useState(false);
  const listId = useId();
  const [query, setQuery] = useState('');
  const selected = options.find((option) => option.value === value) ?? null;

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild disabled={disabled}>
        <button
          type="button"
          id={id}
          role="combobox"
          aria-expanded={open}
          aria-controls={listId}
          aria-invalid={invalid || undefined}
          className={cn(fieldBase, 'flex h-control items-center justify-between gap-2 px-2.5 text-left', !selected && 'text-fg-muted', className)}
          {...aria}
        >
          <span className="truncate">{selected ? selected.label : placeholder}</span>
          <span className="flex items-center gap-1">
            {clearable && selected ? (
              <span
                role="button"
                tabIndex={-1}
                aria-label="Clear"
                className="rounded-sm p-0.5 text-fg-muted hover:bg-hover"
                onPointerDown={(event) => {
                  event.preventDefault();
                  event.stopPropagation();
                  onChange(null, null);
                }}
              >
                <Icon icon={X} />
              </span>
            ) : null}
            <Icon icon={ChevronDown} className="text-fg-muted" />
          </span>
        </button>
      </PopoverTrigger>
      <PopoverContent id={listId} className="w-[var(--radix-popover-trigger-width)] p-0" align="start">
        <Command shouldFilter={!onSearch} className="flex flex-col">
          <Command.Input
            value={query}
            onValueChange={(next) => {
              setQuery(next);
              onSearch?.(next);
            }}
            placeholder={searchPlaceholder}
            className="h-9 border-b border-line bg-transparent px-3 text-base outline-none placeholder:text-fg-muted"
          />
          <Command.List className="max-h-72 overflow-y-auto p-1">
            {loading ? (
              <div className="flex items-center gap-2 px-2 py-2 text-sm text-fg-muted">
                <Spinner /> Searching…
              </div>
            ) : null}
            <Command.Empty className="px-2 py-2 text-sm text-fg-muted">{emptyText}</Command.Empty>
            {options.map((option) => (
              <Command.Item
                key={option.value}
                value={`${option.label} ${option.value}`}
                {...(option.disabled ? { disabled: true } : {})}
                onSelect={() => {
                  onChange(option.value, option);
                  setOpen(false);
                }}
                className="flex min-h-8 cursor-default items-center gap-2 rounded-sm px-2 py-1 text-base aria-selected:bg-hover data-[disabled=true]:opacity-50"
              >
                <Icon icon={Check} className={cn('text-action', option.value === value ? 'opacity-100' : 'opacity-0')} />
                {option.icon}
                <span className="flex min-w-0 flex-col">
                  <span className="truncate">{option.label}</span>
                  {option.description ? <span className="truncate text-xs text-fg-muted">{option.description}</span> : null}
                </span>
              </Command.Item>
            ))}
            {onCreate && query.trim() && !options.some((o) => o.label.toLowerCase() === query.trim().toLowerCase()) ? (
              <Command.Item
                value={`__create__ ${query}`}
                onSelect={() => {
                  onCreate(query.trim());
                  setOpen(false);
                }}
                className="flex h-8 cursor-default items-center gap-2 rounded-sm px-2 text-base text-fg-link aria-selected:bg-hover"
              >
                <Icon icon={Plus} /> {createLabel(query.trim())}
              </Command.Item>
            ) : null}
          </Command.List>
        </Command>
      </PopoverContent>
    </Popover>
  );
}

// --- MultiSelect -----------------------------------------------------------

export interface MultiSelectProps {
  readonly value: readonly string[];
  readonly onChange: (value: string[]) => void;
  readonly options: readonly Option[];
  readonly placeholder?: string;
  readonly disabled?: boolean;
  readonly invalid?: boolean;
  readonly id?: string;
  readonly className?: string;
  readonly 'aria-label'?: string;
  readonly maxChips?: number;
}

export function MultiSelect({
  value,
  onChange,
  options,
  placeholder = 'Select…',
  disabled,
  invalid,
  id,
  className,
  maxChips = 3,
  ...aria
}: MultiSelectProps) {
  const [open, setOpen] = useState(false);
  const listId = useId();
  const selected = useMemo(() => options.filter((option) => value.includes(option.value)), [options, value]);
  const toggle = (next: string) =>
    onChange(value.includes(next) ? value.filter((v) => v !== next) : [...value, next]);

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild disabled={disabled}>
        <button
          type="button"
          id={id}
          role="combobox"
          aria-expanded={open}
          aria-controls={listId}
          aria-invalid={invalid || undefined}
          className={cn(fieldBase, 'flex min-h-control flex-wrap items-center gap-1 px-1.5 py-1 text-left', className)}
          {...aria}
        >
          {selected.length === 0 ? <span className="px-1 text-fg-muted">{placeholder}</span> : null}
          {selected.slice(0, maxChips).map((option) => (
            <span key={option.value} className="inline-flex h-6 items-center gap-1 rounded-sm bg-subtle px-1.5 text-sm">
              {option.label}
            </span>
          ))}
          {selected.length > maxChips ? <span className="px-1 text-sm text-fg-muted">+{selected.length - maxChips}</span> : null}
          <Icon icon={ChevronDown} className="ml-auto mr-1 text-fg-muted" />
        </button>
      </PopoverTrigger>
      <PopoverContent id={listId} className="w-[var(--radix-popover-trigger-width)] p-0">
        <Command className="flex flex-col">
          <Command.Input placeholder="Search…" className="h-9 border-b border-line bg-transparent px-3 text-base outline-none placeholder:text-fg-muted" />
          <Command.List className="max-h-72 overflow-y-auto p-1">
            <Command.Empty className="px-2 py-2 text-sm text-fg-muted">No matches</Command.Empty>
            {options.map((option) => {
              const checked = value.includes(option.value);
              return (
                <Command.Item
                  key={option.value}
                  value={`${option.label} ${option.value}`}
                  onSelect={() => toggle(option.value)}
                  aria-checked={checked}
                  className="flex h-8 cursor-default items-center gap-2 rounded-sm px-2 text-base aria-selected:bg-hover"
                >
                  <span
                    aria-hidden
                    className={cn(
                      'flex size-4 items-center justify-center rounded-sm border',
                      checked ? 'border-action bg-action text-action-on' : 'border-line-strong',
                    )}
                  >
                    {checked ? <Check className="size-3" strokeWidth={2.5} /> : null}
                  </span>
                  {option.label}
                </Command.Item>
              );
            })}
          </Command.List>
        </Command>
      </PopoverContent>
    </Popover>
  );
}
