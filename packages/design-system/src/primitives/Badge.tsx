import * as RadixAvatar from '@radix-ui/react-avatar';
import type { HTMLAttributes, ReactNode } from 'react';
import { cn } from '../utils/cn.js';

export type Tone = 'neutral' | 'info' | 'success' | 'warning' | 'danger' | 'violet' | 'teal' | 'brand';

const TONE: Record<Tone, string> = {
  neutral: 'bg-neutral-bg text-neutral-fg',
  info: 'bg-info-bg text-info-fg',
  success: 'bg-success-bg text-success-fg',
  warning: 'bg-warning-bg text-warning-fg',
  danger: 'bg-danger-bg text-danger-fg',
  violet: 'bg-violet-bg text-violet-fg',
  teal: 'bg-teal-bg text-teal-fg',
  brand: 'bg-brand-50 text-brand-700',
};

export interface BadgeProps extends HTMLAttributes<HTMLSpanElement> {
  readonly tone?: Tone;
  readonly icon?: ReactNode;
}

const DOT: Record<Tone, string> = {
  neutral: 'text-fg-muted',
  info: 'text-info-fg',
  success: 'text-success-fg',
  warning: 'text-warning-fg',
  danger: 'text-danger-fg',
  violet: 'text-violet-fg',
  teal: 'text-teal-fg',
  brand: 'text-fg',
};

export function Badge({ tone = 'neutral', icon, className, children, ...props }: BadgeProps) {
  return (
    <span
      className={cn('inline-flex h-6 items-center gap-1.5 whitespace-nowrap rounded-md border border-line bg-surface px-2 text-xs font-medium text-fg-secondary', className)}
      {...props}
    >
      {icon ?? <span aria-hidden className={cn('size-1.5 rounded-full bg-current', DOT[tone])} />}
      {children}
    </span>
  );
}

/**
 * Soft status pills (tinted background, strong text) for lead/deal/SLA/risk
 * states. The label is always rendered — colour is never the only signal
 * (WCAG, FR-15.3). Class strings are literal so Tailwind can see them.
 */
const STATUS = {
  lead: {
    new: 'bg-lead-new-bg text-lead-new-fg',
    contacted: 'bg-lead-contacted-bg text-lead-contacted-fg',
    working: 'bg-lead-working-bg text-lead-working-fg',
    qualified: 'bg-lead-qualified-bg text-lead-qualified-fg',
    converted: 'bg-lead-converted-bg text-lead-converted-fg',
    unqualified: 'bg-lead-unqualified-bg text-lead-unqualified-fg',
    nurture: 'bg-lead-nurture-bg text-lead-nurture-fg',
  },
  deal: {
    open: 'bg-deal-open-bg text-deal-open-fg',
    won: 'bg-deal-won-bg text-deal-won-fg',
    lost: 'bg-deal-lost-bg text-deal-lost-fg',
  },
  sla: {
    ok: 'bg-sla-ok-bg text-sla-ok-fg',
    warn: 'bg-sla-warn-bg text-sla-warn-fg',
    breached: 'bg-sla-breached-bg text-sla-breached-fg',
  },
  risk: {
    low: 'bg-risk-low-bg text-risk-low-fg',
    med: 'bg-risk-med-bg text-risk-med-fg',
    high: 'bg-risk-high-bg text-risk-high-fg',
  },
} as const;

type StatusKind = keyof typeof STATUS;

export interface StatusPillProps<K extends StatusKind> extends Omit<HTMLAttributes<HTMLSpanElement>, 'children'> {
  readonly kind: K;
  readonly value: keyof (typeof STATUS)[K];
  /** Display text; defaults to a humanised value. Pass a translated string from the app. */
  readonly label?: ReactNode;
  readonly icon?: ReactNode;
}

export function StatusPill<K extends StatusKind>({ kind, value, label, icon, className, ...props }: StatusPillProps<K>) {
  const classes = (STATUS[kind] as Record<string, string>)[value as string] ?? TONE.neutral;
  const text = label ?? String(value).replace(/_/g, ' ').replace(/^\w/, (c) => c.toUpperCase());
  return (
    <span
      className={cn('inline-flex h-6 items-center gap-1.5 whitespace-nowrap rounded-md border border-line bg-surface px-2 text-xs font-medium text-fg-secondary', className)}
      {...props}
    >
      {icon ?? <span aria-hidden className={cn('size-1.5 rounded-full bg-current', classes.split(' ').filter((c) => c.startsWith('text-')))} />}
      {text}
    </span>
  );
}

// --- Avatar ----------------------------------------------------------------

const AVATAR_TONES = [TONE.info, TONE.success, TONE.violet, TONE.teal, TONE.warning, TONE.brand, TONE.danger];
const AVATAR_SIZE = { xs: 'size-5 text-[0.5625rem]', sm: 'size-6 text-xs', md: 'size-8 text-sm', lg: 'size-10 text-base' } as const;

function initials(name: string): string {
  const parts = name.trim().split(/[\s._@-]+/).filter(Boolean);
  return ((parts[0]?.[0] ?? '?') + (parts.length > 1 ? (parts[parts.length - 1]?.[0] ?? '') : '')).toUpperCase();
}

function toneFor(name: string): string {
  let hash = 0;
  for (const char of name) hash = (hash * 31 + char.charCodeAt(0)) >>> 0;
  return AVATAR_TONES[hash % AVATAR_TONES.length] ?? TONE.neutral;
}

export interface AvatarProps {
  readonly name: string;
  readonly src?: string | null;
  readonly size?: keyof typeof AVATAR_SIZE;
  readonly className?: string;
}

export function Avatar({ name, src, size = 'sm', className }: AvatarProps) {
  return (
    <RadixAvatar.Root
      className={cn('inline-flex shrink-0 select-none items-center justify-center overflow-hidden rounded-full font-medium', AVATAR_SIZE[size], toneFor(name), className)}
      title={name}
    >
      {src ? <RadixAvatar.Image src={src} alt={name} className="size-full object-cover" /> : null}
      <RadixAvatar.Fallback aria-label={name}>{initials(name)}</RadixAvatar.Fallback>
    </RadixAvatar.Root>
  );
}

export function AvatarStack({ names, max = 3, size = 'sm' }: { names: readonly string[]; max?: number; size?: AvatarProps['size'] }) {
  const shown = names.slice(0, max);
  return (
    <div className="flex items-center -space-x-1.5" aria-label={names.join(', ')}>
      {shown.map((name) => (
        <Avatar key={name} name={name} size={size} className="ring-2 ring-surface" />
      ))}
      {names.length > max ? (
        <span className={cn('inline-flex items-center justify-center rounded-full bg-subtle font-medium text-fg-secondary ring-2 ring-surface', AVATAR_SIZE[size ?? 'sm'])}>
          +{names.length - max}
        </span>
      ) : null}
    </div>
  );
}
