import * as RadixSeparator from '@radix-ui/react-separator';
import type { HTMLAttributes } from 'react';
import { cn } from '../utils/cn.js';

export function Kbd({ className, ...props }: HTMLAttributes<HTMLElement>) {
  return (
    <kbd
      className={cn(
        'inline-flex h-5 min-w-5 items-center justify-center rounded-sm border border-line bg-subtle px-1 font-mono text-xs text-fg-secondary',
        className,
      )}
      {...props}
    />
  );
}

export function Divider({
  orientation = 'horizontal',
  className,
  decorative = true,
}: {
  orientation?: 'horizontal' | 'vertical';
  className?: string;
  decorative?: boolean;
}) {
  return (
    <RadixSeparator.Root
      orientation={orientation}
      decorative={decorative}
      className={cn('shrink-0 bg-line', orientation === 'horizontal' ? 'h-px w-full' : 'h-full w-px', className)}
    />
  );
}

/** Shaped like the content it stands in for — never a spinner (design direction). */
export function Skeleton({ className, ...props }: HTMLAttributes<HTMLDivElement>) {
  return <div aria-hidden className={cn('skeleton-shimmer animate-shimmer rounded-md', className)} {...props} />;
}
