import { TZDate } from '@date-fns/tz';
import { format, isValid, parse } from 'date-fns';
import { AsYouType, getCountries, getCountryCallingCode, parsePhoneNumberFromString, type CountryCode } from 'libphonenumber-js';
import { CalendarDays, UploadCloud, X } from 'lucide-react';
import { forwardRef, useCallback, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { DayPicker, type DateRange } from 'react-day-picker';
import { Icon } from '../primitives/Icon.js';
import { Input, fieldBase } from '../primitives/Input.js';
import { Popover, PopoverContent, PopoverTrigger } from '../primitives/Tooltip.js';
import { cn } from '../utils/cn.js';

// --- DatePicker / DateRangePicker --------------------------------------------

const dayPickerClassNames = {
  root: 'text-sm text-fg',
  months: 'flex gap-4',
  month_caption: 'flex h-8 items-center justify-center text-sm font-semibold',
  nav: 'absolute inset-x-2 top-2 flex justify-between',
  button_previous: 'size-8 rounded-md hover:bg-hover flex items-center justify-center',
  button_next: 'size-8 rounded-md hover:bg-hover flex items-center justify-center',
  weekday: 'size-8 text-xs font-medium text-fg-muted',
  day: 'size-8 p-0 text-center',
  day_button: 'tabular size-8 rounded-md hover:bg-hover aria-selected:font-semibold',
  selected: 'bg-action text-action-on rounded-md',
  range_middle: 'bg-brand-50 text-brand-700 rounded-none',
  today: 'font-semibold text-fg-link',
  outside: 'text-fg-muted opacity-50',
  disabled: 'opacity-40',
} as const;

export interface DatePickerProps {
  /** ISO date (YYYY-MM-DD) — the API's date format. */
  readonly value: string | null;
  readonly onChange: (value: string | null) => void;
  /** IANA zone the date is interpreted in (the user's or the territory's). */
  readonly timeZone?: string;
  readonly placeholder?: string;
  readonly disabled?: boolean;
  readonly invalid?: boolean;
  readonly id?: string;
  readonly className?: string;
  readonly 'aria-label'?: string;
}

function isoToDate(value: string | null, timeZone?: string): Date | undefined {
  if (!value) return undefined;
  const [year, month, day] = value.split('-').map(Number);
  if (!year || !month || !day) return undefined;
  return timeZone ? new TZDate(year, month - 1, day, timeZone) : new Date(year, month - 1, day);
}

function dateToIso(date: Date | undefined): string | null {
  return date && isValid(date) ? format(date, 'yyyy-MM-dd') : null;
}

export function DatePicker({ value, onChange, timeZone, placeholder = 'Pick a date', disabled, invalid, id, className, ...aria }: DatePickerProps) {
  const [open, setOpen] = useState(false);
  const selected = isoToDate(value, timeZone);
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild disabled={disabled}>
        <button
          type="button"
          id={id}
          data-invalid={invalid || undefined}
          className={cn(fieldBase, 'flex h-control items-center gap-2 px-2.5 text-left', !selected && 'text-fg-muted', className)}
          {...aria}
        >
          <Icon icon={CalendarDays} className="text-fg-muted" />
          <span className="tabular">{selected ? format(selected, 'd MMM yyyy') : placeholder}</span>
        </button>
      </PopoverTrigger>
      <PopoverContent className="relative w-auto p-3">
        <DayPicker
          mode="single"
          selected={selected}
          onSelect={(date) => {
            onChange(dateToIso(date));
            setOpen(false);
          }}
          {...(timeZone ? { timeZone } : {})}
          classNames={dayPickerClassNames}
          weekStartsOn={1}
        />
        {value ? (
          <button type="button" className="mt-2 text-xs text-fg-link hover:underline" onClick={() => onChange(null)}>
            Clear
          </button>
        ) : null}
      </PopoverContent>
    </Popover>
  );
}

export interface DateRangeValue {
  readonly from: string | null;
  readonly to: string | null;
}

export function DateRangePicker({
  value,
  onChange,
  timeZone,
  presets,
  className,
  'aria-label': ariaLabel = 'Date range',
}: {
  value: DateRangeValue;
  onChange: (value: DateRangeValue) => void;
  timeZone?: string;
  presets?: ReadonlyArray<{ label: string; range: DateRangeValue }>;
  className?: string;
  'aria-label'?: string;
}) {
  const [open, setOpen] = useState(false);
  const range: DateRange | undefined = value.from ? { from: isoToDate(value.from, timeZone), to: isoToDate(value.to, timeZone) } : undefined;
  const label = range?.from
    ? `${format(range.from, 'd MMM yyyy')} – ${range.to ? format(range.to, 'd MMM yyyy') : '…'}`
    : 'Any date';
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button type="button" aria-label={ariaLabel} className={cn(fieldBase, 'flex h-control w-auto items-center gap-2 px-2.5 text-left', className)}>
          <Icon icon={CalendarDays} className="text-fg-muted" />
          <span className="tabular whitespace-nowrap">{label}</span>
        </button>
      </PopoverTrigger>
      <PopoverContent className="relative flex w-auto gap-3 p-3">
        {presets?.length ? (
          <div className="flex w-36 flex-col gap-0.5 border-r border-line pr-3">
            {presets.map((preset) => (
              <button
                key={preset.label}
                type="button"
                className="rounded-sm px-2 py-1 text-left text-sm hover:bg-hover"
                onClick={() => {
                  onChange(preset.range);
                  setOpen(false);
                }}
              >
                {preset.label}
              </button>
            ))}
          </div>
        ) : null}
        <DayPicker
          mode="range"
          numberOfMonths={2}
          selected={range}
          onSelect={(next) => onChange({ from: dateToIso(next?.from), to: dateToIso(next?.to) })}
          {...(timeZone ? { timeZone } : {})}
          classNames={dayPickerClassNames}
          weekStartsOn={1}
        />
      </PopoverContent>
    </Popover>
  );
}

// --- CurrencyInput -----------------------------------------------------------

export const CURRENCIES = ['INR', 'AED', 'USD'] as const;
export type Currency = (typeof CURRENCIES)[number];
const LOCALE: Record<Currency, string> = { INR: 'en-IN', AED: 'en-AE', USD: 'en-US' };

export function formatMoney(amount: number | null | undefined, currency: string, options: { compact?: boolean } = {}): string {
  if (amount === null || amount === undefined || Number.isNaN(amount)) return '—';
  return new Intl.NumberFormat(LOCALE[currency as Currency] ?? 'en-IN', {
    style: 'currency',
    currency,
    maximumFractionDigits: options.compact ? 1 : 2,
    minimumFractionDigits: 0,
    ...(options.compact ? { notation: 'compact' } : {}),
  }).format(amount);
}

export interface CurrencyInputProps {
  readonly value: number | null;
  readonly onChange: (value: number | null) => void;
  readonly currency: string;
  readonly onCurrencyChange?: (currency: Currency) => void;
  readonly disabled?: boolean;
  readonly invalid?: boolean;
  readonly id?: string;
  readonly className?: string;
  readonly 'aria-label'?: string;
}

/** Shows grouping while reading, plain digits while typing; emits a number. */
export function CurrencyInput({ value, onChange, currency, onCurrencyChange, disabled, invalid, id, className, ...aria }: CurrencyInputProps) {
  const [draft, setDraft] = useState<string | null>(null);
  const display = draft ?? (value === null ? '' : new Intl.NumberFormat(LOCALE[currency as Currency] ?? 'en-IN').format(value));
  return (
    <div className={cn(fieldBase, 'flex h-control items-center gap-2 pl-1 pr-2.5', className)} aria-invalid={invalid || undefined}>
      {onCurrencyChange ? (
        <select
          aria-label="Currency"
          value={currency}
          disabled={disabled}
          onChange={(event) => onCurrencyChange(event.target.value as Currency)}
          className="h-full rounded-sm bg-transparent px-1 font-mono text-sm text-fg-secondary outline-none hover:bg-hover"
        >
          {CURRENCIES.map((code) => (
            <option key={code}>{code}</option>
          ))}
        </select>
      ) : (
        <span className="px-1.5 font-mono text-sm text-fg-muted">{currency}</span>
      )}
      <input
        id={id}
        inputMode="decimal"
        disabled={disabled}
        value={display}
        onFocus={() => setDraft(value === null ? '' : String(value))}
        onChange={(event) => setDraft(event.target.value.replace(/[^\d.]/g, ''))}
        onBlur={() => {
          const parsed = draft === null || draft === '' ? null : Number(draft);
          onChange(parsed === null || Number.isNaN(parsed) ? null : parsed);
          setDraft(null);
        }}
        className="tabular h-full min-w-0 flex-1 bg-transparent text-right outline-none"
        {...aria}
      />
    </div>
  );
}

// --- PhoneInput ------------------------------------------------------------

function flag(country: string): string {
  return country.toUpperCase().replace(/./g, (char) => String.fromCodePoint(127397 + char.charCodeAt(0)));
}

export interface PhoneInputProps {
  /** E.164, e.g. +919845000001 — what the API stores. */
  readonly value: string | null;
  readonly onChange: (e164: string | null, meta: { valid: boolean }) => void;
  readonly defaultCountry?: CountryCode;
  readonly disabled?: boolean;
  readonly invalid?: boolean;
  readonly id?: string;
  readonly className?: string;
  readonly 'aria-label'?: string;
}

export function PhoneInput({ value, onChange, defaultCountry = 'IN', disabled, invalid, id, className, ...aria }: PhoneInputProps) {
  const parsed = value ? parsePhoneNumberFromString(value) : undefined;
  const [country, setCountry] = useState<CountryCode>(parsed?.country ?? defaultCountry);
  const [text, setText] = useState(parsed ? parsed.formatNational() : '');
  const countries = useMemo(() => getCountries(), []);
  const emit = (nextText: string, nextCountry: CountryCode) => {
    const number = parsePhoneNumberFromString(nextText, nextCountry);
    onChange(number ? number.number : nextText.trim() ? nextText : null, { valid: Boolean(number?.isValid()) });
  };
  return (
    <div className={cn(fieldBase, 'flex h-control items-center gap-1 pl-1 pr-2.5', className)} aria-invalid={invalid || undefined}>
      <select
        aria-label="Country code"
        value={country}
        disabled={disabled}
        onChange={(event) => {
          const next = event.target.value as CountryCode;
          setCountry(next);
          emit(text, next);
        }}
        className="h-full max-w-24 rounded-sm bg-transparent px-1 text-sm outline-none hover:bg-hover"
      >
        {countries.map((code) => (
          <option key={code} value={code}>
            {flag(code)} +{getCountryCallingCode(code)}
          </option>
        ))}
      </select>
      <input
        id={id}
        type="tel"
        inputMode="tel"
        autoComplete="tel"
        disabled={disabled}
        value={text}
        onChange={(event) => {
          const formatted = new AsYouType(country).input(event.target.value);
          setText(formatted);
          emit(formatted, country);
        }}
        className="tabular h-full min-w-0 flex-1 bg-transparent outline-none"
        {...aria}
      />
    </div>
  );
}

// --- TagInput --------------------------------------------------------------

export const TagInput = forwardRef<HTMLInputElement, {
  value: readonly string[];
  onChange: (value: string[]) => void;
  suggestions?: readonly string[];
  placeholder?: string;
  id?: string;
  invalid?: boolean;
  className?: string;
  'aria-label'?: string;
}>(function TagInput({ value, onChange, suggestions = [], placeholder = 'Add tag…', id, invalid, className, ...aria }, ref) {
  const [text, setText] = useState('');
  const add = (tag: string) => {
    const clean = tag.trim();
    if (clean && !value.includes(clean)) onChange([...value, clean]);
    setText('');
  };
  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'Enter' || event.key === ',') {
      event.preventDefault();
      add(text);
    } else if (event.key === 'Backspace' && !text && value.length) {
      onChange(value.slice(0, -1));
    }
  };
  const listId = `${id ?? 'tags'}-suggestions`;
  return (
    <div className={cn(fieldBase, 'flex min-h-control flex-wrap items-center gap-1 px-1.5 py-1', className)} aria-invalid={invalid || undefined}>
      {value.map((tag) => (
        <span key={tag} className="inline-flex h-6 items-center gap-1 rounded-sm bg-subtle pl-1.5 pr-0.5 text-sm">
          {tag}
          <button type="button" aria-label={`Remove ${tag}`} className="rounded-sm p-0.5 text-fg-muted hover:bg-inset" onClick={() => onChange(value.filter((t) => t !== tag))}>
            <X className="size-3" aria-hidden />
          </button>
        </span>
      ))}
      <input
        ref={ref}
        id={id}
        value={text}
        list={suggestions.length ? listId : undefined}
        placeholder={value.length ? '' : placeholder}
        onChange={(event) => setText(event.target.value)}
        onKeyDown={onKeyDown}
        onBlur={() => text && add(text)}
        className="h-6 min-w-24 flex-1 bg-transparent px-1 outline-none placeholder:text-fg-muted"
        {...aria}
      />
      {suggestions.length ? (
        <datalist id={listId}>
          {suggestions.filter((s) => !value.includes(s)).map((s) => (
            <option key={s} value={s} />
          ))}
        </datalist>
      ) : null}
    </div>
  );
});

// --- FileDropzone ------------------------------------------------------------

export interface FileDropzoneProps {
  readonly onFiles: (files: File[]) => void;
  readonly accept?: string;
  readonly multiple?: boolean;
  readonly maxBytes?: number;
  readonly hint?: ReactNode;
  readonly disabled?: boolean;
  readonly onReject?: (reason: string) => void;
  readonly className?: string;
}

export function FileDropzone({ onFiles, accept, multiple, maxBytes, hint, disabled, onReject, className }: FileDropzoneProps) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [dragging, setDragging] = useState(false);
  const handle = useCallback(
    (list: FileList | null) => {
      const files = Array.from(list ?? []);
      const tooBig = maxBytes ? files.find((file) => file.size > maxBytes) : undefined;
      if (tooBig) {
        onReject?.(`${tooBig.name} is larger than ${Math.round((maxBytes ?? 0) / 1024 / 1024)} MB.`);
        return;
      }
      if (files.length) onFiles(multiple ? files : files.slice(0, 1));
    },
    [maxBytes, multiple, onFiles, onReject],
  );
  // The hidden file input sits beside the drop target, not inside it: an
  // input nested in role="button" is a nested interactive control (axe).
  return (
    <>
    <div
      role="button"
      tabIndex={disabled ? -1 : 0}
      aria-disabled={disabled || undefined}
      onClick={() => inputRef.current?.click()}
      onKeyDown={(event) => {
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault();
          inputRef.current?.click();
        }
      }}
      onDragOver={(event) => {
        event.preventDefault();
        setDragging(true);
      }}
      onDragLeave={() => setDragging(false)}
      onDrop={(event) => {
        event.preventDefault();
        setDragging(false);
        if (!disabled) handle(event.dataTransfer.files);
      }}
      className={cn(
        'flex cursor-pointer flex-col items-center justify-center gap-2 rounded-lg border border-dashed border-line-strong bg-subtle px-6 py-10 text-center transition-colors duration-fast hover:border-brand-500',
        dragging && 'border-brand-500 bg-brand-50',
        disabled && 'pointer-events-none opacity-50',
        className,
      )}
    >
      <Icon icon={UploadCloud} size="md" className="text-fg-muted" />
      <p className="text-sm font-medium text-fg">Drop a file here or click to browse</p>
      {hint ? <p className="text-xs text-fg-muted">{hint}</p> : null}
    </div>
    <input
      ref={inputRef}
      type="file"
      className="sr-only"
      tabIndex={-1}
      aria-hidden
      {...(accept ? { accept } : {})}
      {...(multiple ? { multiple } : {})}
      onChange={(event) => handle(event.target.files)}
    />
    </>
  );
}

export { Input, parse as parseDate };
