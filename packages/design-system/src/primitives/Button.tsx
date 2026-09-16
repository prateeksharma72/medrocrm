import { Slot } from '@radix-ui/react-slot';
import { cva, type VariantProps } from 'class-variance-authority';
import type { LucideIcon } from 'lucide-react';
import { forwardRef, type ButtonHTMLAttributes, type ReactNode } from 'react';
import { cn } from '../utils/cn.js';
import { Icon, Spinner } from './Icon.js';
import { Tooltip } from './Tooltip.js';

export const buttonVariants = cva(
  [
    'inline-flex select-none items-center justify-center gap-2 whitespace-nowrap rounded-lg font-medium',
    'transition-[background-color,border-color,color,box-shadow,transform] duration-fast ease-out',
    'active:scale-[0.98] disabled:pointer-events-none disabled:opacity-40',
  ].join(' '),
  {
    variants: {
      variant: {
        // One dark CTA per view; everything else is glass or nothing.
        primary: 'bg-action text-action-on shadow-sm hover:bg-action-hover',
        secondary: 'glass-flat text-fg shadow-sm hover:bg-surface/75 hover:border-glass-highlight',
        ghost: 'text-fg-secondary hover:bg-hover hover:text-fg',
        danger: 'border border-danger-border bg-danger-bg text-danger-fg hover:bg-danger hover:text-action-on',
        link: 'h-auto px-0 text-fg-link underline-offset-2 hover:underline',
      },
      size: {
        sm: 'h-8 px-3 text-sm',
        md: 'h-control px-4 text-base',
        lg: 'h-12 px-5 text-md',
      },
    },
    defaultVariants: { variant: 'secondary', size: 'md' },
  },
);

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement>, VariantProps<typeof buttonVariants> {
  readonly asChild?: boolean;
  readonly loading?: boolean;
  readonly leadingIcon?: LucideIcon;
  readonly trailingIcon?: LucideIcon;
}

export const Button = forwardRef<HTMLButtonElement, ButtonProps>(function Button(
  { className, variant, size, asChild, loading, leadingIcon, trailingIcon, children, disabled, type, ...props },
  ref,
) {
  const Component = asChild ? Slot : 'button';
  return (
    <Component
      ref={ref}
      className={cn(buttonVariants({ variant, size }), className)}
      disabled={asChild ? undefined : disabled || loading}
      aria-busy={loading || undefined}
      type={asChild ? undefined : (type ?? 'button')}
      {...props}
    >
      {asChild ? (
        children
      ) : (
        <>
          {loading ? <Spinner label="" /> : leadingIcon ? <Icon icon={leadingIcon} /> : null}
          {children}
          {trailingIcon && !loading ? <Icon icon={trailingIcon} /> : null}
        </>
      )}
    </Component>
  );
});

export interface IconButtonProps extends Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'children'> {
  readonly icon: LucideIcon;
  /** Required: an icon-only control has no other accessible name. Also shown as the tooltip. */
  readonly label: string;
  readonly variant?: 'ghost' | 'secondary' | 'primary' | 'danger';
  readonly size?: 'sm' | 'md';
  readonly tooltip?: boolean;
  readonly shortcut?: ReactNode;
}

export const IconButton = forwardRef<HTMLButtonElement, IconButtonProps>(function IconButton(
  { icon, label, variant = 'ghost', size = 'md', tooltip = true, shortcut, className, type, ...props },
  ref,
) {
  const button = (
    <button
      ref={ref}
      type={type ?? 'button'}
      aria-label={label}
      className={cn(buttonVariants({ variant, size }), size === 'sm' ? 'size-8 px-0' : 'size-control px-0', className)}
      {...props}
    >
      <Icon icon={icon} size={size === 'sm' ? 'sm' : 'md'} />
    </button>
  );
  return tooltip ? (
    <Tooltip content={label} shortcut={shortcut}>
      {button}
    </Tooltip>
  ) : (
    button
  );
});

export function Link({ className, children, ...props }: React.AnchorHTMLAttributes<HTMLAnchorElement>) {
  return (
    <a className={cn('text-fg-link underline-offset-2 hover:underline', className)} {...props}>
      {children}
    </a>
  );
}
