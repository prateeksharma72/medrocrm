import * as RadixDialog from '@radix-ui/react-dialog';
import * as RadixLabel from '@radix-ui/react-label';
import * as RadixTabs from '@radix-ui/react-tabs';
import { AlertTriangle, Check, ChevronLeft, ChevronRight, X, type LucideIcon } from 'lucide-react';
import { cloneElement, isValidElement, useEffect, useId, type HTMLAttributes, type ReactElement, type ReactNode } from 'react';
import { Button, IconButton } from '../primitives/Button.js';
import { Icon } from '../primitives/Icon.js';
import { cn } from '../utils/cn.js';

// --- FormField -------------------------------------------------------------

export interface FormFieldProps {
  readonly label: ReactNode;
  readonly children: ReactElement;
  readonly help?: ReactNode;
  readonly error?: ReactNode;
  readonly required?: boolean;
  readonly className?: string;
  /** Put the label beside the control (checkboxes, switches). */
  readonly inline?: boolean;
}

/**
 * Label, control, help and error wired together: the control gets `id`,
 * `aria-describedby` and `aria-invalid`, so screen readers announce the error
 * with the field and not after it.
 */
export function FormField({ label, children, help, error, required, className, inline }: FormFieldProps) {
  const id = useId();
  const helpId = `${id}-help`;
  const errorId = `${id}-error`;
  const describedBy = [help ? helpId : null, error ? errorId : null].filter(Boolean).join(' ') || undefined;
  const control = isValidElement(children)
    ? cloneElement(children as ReactElement<Record<string, unknown>>, {
        id,
        'aria-describedby': describedBy,
        'aria-invalid': error ? true : undefined,
        'aria-required': required || undefined,
        invalid: error ? true : undefined,
      })
    : children;

  return (
    <div className={cn(inline ? 'flex items-center gap-2' : 'flex flex-col gap-1.5', className)}>
      {inline ? control : null}
      <RadixLabel.Root htmlFor={id} className="text-sm font-medium text-fg">
        {label}
        {required ? (
          <span className="ml-0.5 text-danger" aria-hidden>
            *
          </span>
        ) : null}
      </RadixLabel.Root>
      {inline ? null : control}
      {help && !error ? (
        <p id={helpId} className="text-xs text-fg-muted">
          {help}
        </p>
      ) : null}
      {error ? (
        <p id={errorId} role="alert" className="flex items-center gap-1 text-xs text-danger-fg">
          <Icon icon={AlertTriangle} className="size-3" />
          {error}
        </p>
      ) : null}
    </div>
  );
}

// --- Card ------------------------------------------------------------------

export function Card({ className, ...props }: HTMLAttributes<HTMLDivElement>) {
  return <div className={cn('card', className)} {...props} />;
}

export function CardHeader({
  title,
  description,
  actions,
  className,
}: {
  title: ReactNode;
  description?: ReactNode;
  actions?: ReactNode;
  className?: string;
}) {
  return (
    <div className={cn('flex items-start justify-between gap-3 px-4 pb-2 pt-4', className)}>
      <div className="min-w-0">
        <h3 className="text-base font-semibold text-fg">{title}</h3>
        {description ? <p className="mt-0.5 text-sm text-fg-muted">{description}</p> : null}
      </div>
      {actions ? <div className="flex shrink-0 items-center gap-1">{actions}</div> : null}
    </div>
  );
}

export function CardBody({ className, ...props }: HTMLAttributes<HTMLDivElement>) {
  return <div className={cn('px-4 pb-4', className)} {...props} />;
}

// --- Tabs ------------------------------------------------------------------

export const Tabs = RadixTabs.Root;

export function TabsList({ className, ...props }: RadixTabs.TabsListProps) {
  return <RadixTabs.List className={cn('flex h-10 items-end gap-4 border-b border-line', className)} {...props} />;
}

export function TabsTrigger({ className, count, children, ...props }: RadixTabs.TabsTriggerProps & { count?: number }) {
  return (
    <RadixTabs.Trigger
      className={cn(
        '-mb-px flex h-10 items-center gap-1.5 border-b-2 border-transparent px-0.5 text-sm font-medium text-fg-muted transition-colors duration-fast hover:text-fg data-[state=active]:border-action data-[state=active]:text-fg',
        className,
      )}
      {...props}
    >
      {children}
      {count !== undefined ? <span className="tabular rounded-full bg-subtle px-1.5 text-xs text-fg-secondary">{count}</span> : null}
    </RadixTabs.Trigger>
  );
}

export function TabsContent({ className, ...props }: RadixTabs.TabsContentProps) {
  return <RadixTabs.Content className={cn('outline-none', className)} {...props} />;
}

// --- Dialog & Drawer ---------------------------------------------------------

export const Dialog = RadixDialog.Root;
export const DialogTrigger = RadixDialog.Trigger;
export const DialogClose = RadixDialog.Close;

export interface DialogContentProps {
  readonly title: ReactNode;
  readonly description?: ReactNode;
  readonly children?: ReactNode;
  readonly footer?: ReactNode;
  readonly size?: 'sm' | 'md' | 'lg';
  readonly className?: string;
}

const DIALOG_SIZE = { sm: 'max-w-sm', md: 'max-w-lg', lg: 'max-w-3xl' } as const;

export function DialogContent({ title, description, children, footer, size = 'md', className }: DialogContentProps) {
  return (
    <RadixDialog.Portal>
      <RadixDialog.Overlay className="scrim fixed inset-0 z-modal animate-fade-in" />
      <RadixDialog.Content
        className={cn(
          'floating fixed left-1/2 top-[12vh] z-modal flex overflow-hidden rounded-2xl max-h-[76vh] w-[calc(100vw-2rem)] -translate-x-1/2 animate-scale-in flex-col outline-none',
          DIALOG_SIZE[size],
          className,
        )}
        {...(description ? {} : { 'aria-describedby': undefined })}
      >
        <div className="flex items-start justify-between gap-4 px-6 pb-4 pt-6">
          <div>
            <RadixDialog.Title className="text-lg font-semibold text-fg">{title}</RadixDialog.Title>
            {description ? <RadixDialog.Description className="mt-1 text-sm text-fg-muted">{description}</RadixDialog.Description> : null}
          </div>
          <RadixDialog.Close asChild>
            <IconButton icon={X} label="Close" size="sm" tooltip={false} />
          </RadixDialog.Close>
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto px-6 pb-6">{children}</div>
        {footer ? <div className="flex justify-end gap-2 border-t border-line bg-subtle px-6 py-4">{footer}</div> : null}
      </RadixDialog.Content>
    </RadixDialog.Portal>
  );
}

export interface DrawerProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly title: ReactNode;
  readonly description?: ReactNode;
  readonly actions?: ReactNode;
  readonly children?: ReactNode;
  readonly footer?: ReactNode;
  readonly wide?: boolean;
  /** Quick views keep the page interactive behind them. */
  readonly modal?: boolean;
}

/** Right-side panel for quick view and quick create (TAD 4.4). Esc closes. */
export function Drawer({ open, onOpenChange, title, description, actions, children, footer, wide, modal = true }: DrawerProps) {
  // Escape closes a non-modal drawer. Radix marks the key handled for a
  // non-modal layer without closing it, so the drawer listens on the window.
  useEffect(() => {
    if (!open || modal) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      // A select, menu or popover open above the drawer owns the key first; Radix
      // marks Escape handled for a non-modal layer without closing it, so the
      // check is what is open, not defaultPrevented. An inner control that
      // consumes Escape (an inline editor) stops propagation and never reaches here.
      if (document.querySelector('[data-radix-popper-content-wrapper]')) return;
      onOpenChange(false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, modal, onOpenChange]);

  return (
    <RadixDialog.Root open={open} onOpenChange={onOpenChange} modal={modal}>
      <RadixDialog.Portal>
        {modal ? <RadixDialog.Overlay className="scrim fixed inset-0 z-drawer animate-fade-in" /> : null}
        <RadixDialog.Content
          className={cn(
            'fixed inset-y-2 right-2 z-drawer flex w-[calc(100%-1rem)] animate-slide-in-right flex-col overflow-hidden rounded-2xl border border-line bg-surface shadow-lg outline-none',
            wide ? 'max-w-drawer-wide' : 'max-w-drawer',
          )}
          {...(description ? {} : { 'aria-describedby': undefined })}
          onInteractOutside={(event) => {
            if (!modal) event.preventDefault();
          }}
        >
          <div className="flex shrink-0 items-center justify-between gap-3 border-b border-line px-6 py-4">
            <div className="min-w-0">
              <RadixDialog.Title className="truncate text-lg font-semibold tracking-tight text-fg">{title}</RadixDialog.Title>
              {description ? <RadixDialog.Description className="mt-0.5 truncate text-sm text-fg-muted">{description}</RadixDialog.Description> : null}
            </div>
            <div className="flex items-center gap-1">
              {actions}
              <RadixDialog.Close asChild>
                <IconButton icon={X} label="Close" size="sm" tooltip={false} />
              </RadixDialog.Close>
            </div>
          </div>
          <div className="min-h-0 flex-1 overflow-y-auto px-6 py-5">{children}</div>
          {footer ? <div className="flex justify-end gap-2 border-t border-line bg-subtle px-6 py-4">{footer}</div> : null}
        </RadixDialog.Content>
      </RadixDialog.Portal>
    </RadixDialog.Root>
  );
}

// --- Empty / Error ---------------------------------------------------------

export interface StateProps {
  readonly icon?: LucideIcon;
  readonly title: ReactNode;
  readonly description?: ReactNode;
  readonly action?: ReactNode;
  readonly className?: string;
}

/** One clear action, never a dead end (design direction). */
export function EmptyState({ icon, title, description, action, className }: StateProps) {
  return (
    <div className={cn('flex flex-col items-center justify-center gap-2 px-6 py-12 text-center', className)}>
      {icon ? (
        <span className="mb-1 flex size-10 items-center justify-center rounded-full bg-subtle text-fg-muted">
          <Icon icon={icon} size="md" />
        </span>
      ) : null}
      <p className="text-base font-semibold text-fg">{title}</p>
      {description ? <p className="max-w-sm text-sm text-fg-muted">{description}</p> : null}
      {action ? <div className="mt-2">{action}</div> : null}
    </div>
  );
}

export function ErrorState({
  title = 'Something went wrong',
  description,
  onRetry,
  requestId,
  className,
}: {
  title?: ReactNode;
  description?: ReactNode;
  onRetry?: () => void;
  requestId?: string | undefined;
  className?: string;
}) {
  return (
    <div role="alert" className={cn('flex flex-col items-center justify-center gap-2 px-6 py-12 text-center', className)}>
      <span className="mb-1 flex size-10 items-center justify-center rounded-full bg-danger-bg text-danger-fg">
        <Icon icon={AlertTriangle} size="md" />
      </span>
      <p className="text-base font-semibold text-fg">{title}</p>
      {description ? <p className="max-w-sm text-sm text-fg-muted">{description}</p> : null}
      {requestId ? <p className="tabular text-xs text-fg-muted">Ref {requestId}</p> : null}
      {onRetry ? (
        <Button className="mt-2" onClick={onRetry}>
          Try again
        </Button>
      ) : null}
    </div>
  );
}

// --- Stepper & Breadcrumb ----------------------------------------------------

export interface Step {
  readonly key: string;
  readonly label: ReactNode;
  readonly tone?: 'default' | 'won' | 'lost';
}

export function Stepper({
  steps,
  current,
  onSelect,
  className,
  'aria-label': ariaLabel = 'Progress',
}: {
  steps: readonly Step[];
  current: string;
  onSelect?: (key: string) => void;
  className?: string;
  'aria-label'?: string;
}) {
  const index = steps.findIndex((step) => step.key === current);
  return (
    <ol aria-label={ariaLabel} className={cn('flex w-full items-stretch gap-1', className)}>
      {steps.map((step, i) => {
        const state = i < index ? 'done' : i === index ? 'current' : 'todo';
        const content = (
          <>
            {state === 'done' ? <Check className="size-3" strokeWidth={2.5} aria-hidden /> : null}
            <span className="truncate">{step.label}</span>
          </>
        );
        const classes = cn(
          'flex h-8 min-w-0 flex-1 items-center justify-center gap-1 rounded-sm px-2 text-xs font-medium transition-colors duration-fast',
          state === 'done' && 'bg-brand-50 text-brand-700',
          state === 'current' && (step.tone === 'lost' ? 'bg-danger text-action-on' : step.tone === 'won' ? 'bg-success text-action-on' : 'bg-action text-action-on'),
          state === 'todo' && 'bg-subtle text-fg-muted',
          onSelect && state !== 'current' && 'hover:bg-inset hover:text-fg',
        );
        return (
          <li key={step.key} className="flex min-w-0 flex-1" aria-current={state === 'current' ? 'step' : undefined}>
            {onSelect ? (
              <button type="button" className={classes} onClick={() => onSelect(step.key)}>
                {content}
              </button>
            ) : (
              <span className={classes}>{content}</span>
            )}
          </li>
        );
      })}
    </ol>
  );
}

/**
 * The header a route opens with: title, one line of context, and the actions
 * for the page. It sits on the canvas rather than on glass — the panels below
 * it are the surfaces, and a header panel would stack two blurs for nothing.
 */
export function PageHeader({
  title,
  description,
  actions,
  className,
}: {
  title: ReactNode;
  description?: ReactNode;
  actions?: ReactNode;
  className?: string;
}) {
  return (
    <div className={cn('flex flex-wrap items-center justify-between gap-3', className)}>
      <div className="min-w-0">
        <h1 className="truncate text-2xl font-semibold tracking-tight text-fg">{title}</h1>
        {description ? <p className="sr-only">{description}</p> : null}
      </div>
      {actions ? <div className="flex flex-wrap items-center gap-2">{actions}</div> : null}
    </div>
  );
}

/**
 * A segmented control: one glass track, the active segment lifted out of it in
 * near-solid white. Used wherever a view has two or three mutually exclusive
 * modes — board/list/stale, company/my work/customer success, all/unread.
 */
export function Segmented<T extends string>({
  label,
  value,
  onChange,
  options,
  className,
}: {
  label: string;
  value: T;
  onChange: (value: T) => void;
  options: ReadonlyArray<{ value: T; label: ReactNode; icon?: LucideIcon }>;
  className?: string;
}) {
  return (
    <div role="group" aria-label={label} className={cn('card flex items-center gap-1 rounded-full p-1', className)}>
      {options.map((option) => {
        const active = option.value === value;
        const Icon = option.icon;
        return (
          <button
            key={option.value}
            type="button"
            aria-pressed={active}
            onClick={() => onChange(option.value)}
            className={cn(
              'flex h-8 items-center gap-1.5 whitespace-nowrap rounded-full px-3.5 text-sm font-medium transition-all duration-fast',
              active ? 'bg-fg text-canvas shadow-sm' : 'text-fg-secondary hover:bg-hover hover:text-fg',
            )}
          >
            {Icon ? <Icon className="size-4" aria-hidden /> : null}
            {option.label}
          </button>
        );
      })}
    </div>
  );
}

/** A row of pill tabs (saved views, segmented filters) inside a glass strip. */
export function SegmentedControl({
  label,
  className,
  children,
}: {
  label: string;
  className?: string;
  children: ReactNode;
}) {
  return (
    <div role="tablist" aria-label={label} className={cn('panel flex items-center gap-1 overflow-x-auto p-1.5', className)}>
      {children}
    </div>
  );
}

export function Breadcrumb({ items }: { items: ReadonlyArray<{ label: ReactNode; href?: string; onClick?: () => void }> }) {
  return (
    <nav aria-label="Breadcrumb">
      <ol className="flex items-center gap-1 text-sm text-fg-muted">
        {items.map((item, i) => (
          <li key={i} className="flex items-center gap-1">
            {i > 0 ? <ChevronRight className="size-3" aria-hidden /> : null}
            {item.href || item.onClick ? (
              <a href={item.href} onClick={item.onClick} className="hover:text-fg">
                {item.label}
              </a>
            ) : (
              <span aria-current="page" className="text-fg">
                {item.label}
              </span>
            )}
          </li>
        ))}
      </ol>
    </nav>
  );
}

/** Cursor pagination: the API pages by keyset, so there is next/previous and no page numbers. */
export function Pagination({
  hasPrevious,
  hasNext,
  onPrevious,
  onNext,
  summary,
}: {
  hasPrevious: boolean;
  hasNext: boolean;
  onPrevious: () => void;
  onNext: () => void;
  summary?: ReactNode;
}) {
  return (
    <div className="flex items-center justify-between gap-2 px-3 py-2 text-sm text-fg-muted">
      <span className="tabular">{summary}</span>
      <div className="flex gap-1">
        <IconButton icon={ChevronLeft} label="Previous page" size="sm" disabled={!hasPrevious} onClick={onPrevious} />
        <IconButton icon={ChevronRight} label="Next page" size="sm" disabled={!hasNext} onClick={onNext} />
      </div>
    </div>
  );
}
