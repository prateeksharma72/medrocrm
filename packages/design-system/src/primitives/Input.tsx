import * as RadixCheckbox from '@radix-ui/react-checkbox';
import * as RadixRadio from '@radix-ui/react-radio-group';
import * as RadixSwitch from '@radix-ui/react-switch';
import { Check, Minus } from 'lucide-react';
import { forwardRef, type InputHTMLAttributes, type ReactNode, type TextareaHTMLAttributes } from 'react';
import { cn } from '../utils/cn.js';

export const fieldBase =
  [
  'w-full rounded-lg border border-line bg-surface/70 text-base text-fg transition-colors duration-fast',
  'placeholder:text-fg-muted hover:border-line-strong hover:bg-surface/85',
  'focus-within:border-action focus-within:bg-surface',
  'disabled:cursor-not-allowed disabled:bg-subtle disabled:text-fg-muted',
  'aria-[invalid=true]:border-danger data-[invalid=true]:border-danger',
].join(' ');

export interface InputProps extends InputHTMLAttributes<HTMLInputElement> {
  readonly leading?: ReactNode;
  readonly trailing?: ReactNode;
  readonly invalid?: boolean;
}

export const Input = forwardRef<HTMLInputElement, InputProps>(function Input(
  { className, leading, trailing, invalid, type = 'text', ...props },
  ref,
) {
  if (!leading && !trailing) {
    return (
      <input
        ref={ref}
        type={type}
        aria-invalid={invalid || undefined}
        className={cn(fieldBase, 'h-control px-2.5 focus-visible:outline-none', className)}
        {...props}
      />
    );
  }
  return (
    <div
      className={cn(fieldBase, 'flex h-control items-center gap-2 px-2.5', className)}
      aria-invalid={invalid || undefined}
    >
      {leading ? <span className="flex text-fg-muted">{leading}</span> : null}
      <input
        ref={ref}
        type={type}
        aria-invalid={invalid || undefined}
        className="h-full min-w-0 flex-1 bg-transparent outline-none placeholder:text-fg-muted focus-visible:outline-none"
        {...props}
      />
      {trailing ? <span className="flex text-fg-muted">{trailing}</span> : null}
    </div>
  );
});

export const Textarea = forwardRef<HTMLTextAreaElement, TextareaHTMLAttributes<HTMLTextAreaElement> & { invalid?: boolean }>(
  function Textarea({ className, invalid, rows = 3, ...props }, ref) {
    return (
      <textarea
        ref={ref}
        rows={rows}
        aria-invalid={invalid || undefined}
        className={cn(fieldBase, 'px-2.5 py-2 leading-normal focus-visible:outline-none', className)}
        {...props}
      />
    );
  },
);

export const Checkbox = forwardRef<HTMLButtonElement, RadixCheckbox.CheckboxProps>(function Checkbox(
  { className, ...props },
  ref,
) {
  return (
    <RadixCheckbox.Root
      ref={ref}
      className={cn(
        'peer flex size-[1.125rem] shrink-0 items-center justify-center rounded-xs border border-line-strong bg-surface/60 transition-colors duration-fast hover:border-brand-500 disabled:opacity-50 data-[state=checked]:border-action data-[state=indeterminate]:border-action data-[state=checked]:bg-action data-[state=indeterminate]:bg-action data-[state=checked]:text-action-on data-[state=indeterminate]:text-action-on',
        className,
      )}
      {...props}
    >
      <RadixCheckbox.Indicator>
        {props.checked === 'indeterminate' ? <Minus className="size-3" strokeWidth={2.5} /> : <Check className="size-3" strokeWidth={2.5} />}
      </RadixCheckbox.Indicator>
    </RadixCheckbox.Root>
  );
});

export const RadioGroup = forwardRef<HTMLDivElement, RadixRadio.RadioGroupProps>(function RadioGroup({ className, ...props }, ref) {
  return <RadixRadio.Root ref={ref} className={cn('flex flex-col gap-2', className)} {...props} />;
});

export const Radio = forwardRef<HTMLButtonElement, RadixRadio.RadioGroupItemProps>(function Radio({ className, ...props }, ref) {
  return (
    <RadixRadio.Item
      ref={ref}
      className={cn(
        'flex size-4 shrink-0 items-center justify-center rounded-full border border-line-strong bg-surface transition-colors duration-fast hover:border-brand-500 data-[state=checked]:border-action disabled:opacity-50',
        className,
      )}
      {...props}
    >
      <RadixRadio.Indicator className="size-2 rounded-full bg-action" />
    </RadixRadio.Item>
  );
});

export const Switch = forwardRef<HTMLButtonElement, RadixSwitch.SwitchProps>(function Switch({ className, ...props }, ref) {
  return (
    <RadixSwitch.Root
      ref={ref}
      className={cn(
        'relative inline-flex h-5 w-8 shrink-0 items-center rounded-full bg-line-strong transition-colors duration-fast data-[state=checked]:bg-action disabled:opacity-50',
        className,
      )}
      {...props}
    >
      <RadixSwitch.Thumb className="block size-4 translate-x-0.5 rounded-full bg-surface shadow-sm transition-transform duration-fast data-[state=checked]:translate-x-3" />
    </RadixSwitch.Root>
  );
});
