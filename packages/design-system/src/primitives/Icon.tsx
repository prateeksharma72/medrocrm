import type { LucideIcon } from 'lucide-react';
import { cn } from '../utils/cn.js';

export interface IconProps {
  readonly icon: LucideIcon;
  /** sm 16 · md 20 (TAD 4.2 iconography). */
  readonly size?: 'sm' | 'md';
  /** Give a label only when the icon carries meaning on its own; otherwise it is hidden from AT. */
  readonly label?: string;
  readonly className?: string;
}

export function Icon({ icon: Glyph, size = 'sm', label, className }: IconProps) {
  return (
    <Glyph
      className={cn('shrink-0', size === 'sm' ? 'size-4' : 'size-5', className)}
      strokeWidth={1.75}
      aria-hidden={label ? undefined : true}
      aria-label={label}
      role={label ? 'img' : undefined}
      focusable={false}
    />
  );
}

export function Spinner({ className, label = 'Loading' }: { className?: string; label?: string }) {
  return (
    <svg className={cn('size-4 animate-spin text-current', className)} viewBox="0 0 24 24" fill="none" role="status" aria-label={label}>
      <circle cx="12" cy="12" r="9" stroke="currentColor" strokeOpacity="0.2" strokeWidth="3" />
      <path d="M21 12a9 9 0 0 0-9-9" stroke="currentColor" strokeWidth="3" strokeLinecap="round" />
    </svg>
  );
}
