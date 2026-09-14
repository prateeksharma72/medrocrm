import * as RadixPopover from '@radix-ui/react-popover';
import * as RadixTooltip from '@radix-ui/react-tooltip';
import type { ReactNode } from 'react';
import { cn } from '../utils/cn.js';
import { Kbd } from './Kbd.js';

export const TooltipProvider = RadixTooltip.Provider;

export interface TooltipProps {
  readonly content: ReactNode;
  readonly children: ReactNode;
  readonly shortcut?: ReactNode;
  readonly side?: 'top' | 'right' | 'bottom' | 'left';
}

/** Tooltips supplement a visible or accessible name; they never carry the only label. */
export function Tooltip({ content, children, shortcut, side = 'top' }: TooltipProps) {
  return (
    <RadixTooltip.Provider delayDuration={300} skipDelayDuration={100}>
      <RadixTooltip.Root>
        <RadixTooltip.Trigger asChild>{children}</RadixTooltip.Trigger>
        <RadixTooltip.Portal>
          <RadixTooltip.Content
            side={side}
            sideOffset={6}
            className="z-dropdown flex animate-fade-in items-center gap-2 rounded-md bg-fg px-2 py-1 text-xs text-fg-inverse shadow-md"
          >
            {content}
            {shortcut ? <Kbd className="border-transparent bg-fg-secondary text-fg-inverse">{shortcut}</Kbd> : null}
          </RadixTooltip.Content>
        </RadixTooltip.Portal>
      </RadixTooltip.Root>
    </RadixTooltip.Provider>
  );
}

export const Popover = RadixPopover.Root;
export const PopoverTrigger = RadixPopover.Trigger;
export const PopoverAnchor = RadixPopover.Anchor;
export const PopoverClose = RadixPopover.Close;

export function PopoverContent({
  className,
  children,
  align = 'start',
  sideOffset = 6,
  ...props
}: RadixPopover.PopoverContentProps) {
  return (
    <RadixPopover.Portal>
      <RadixPopover.Content
        align={align}
        sideOffset={sideOffset}
        className={cn(
          'z-dropdown min-w-48 animate-scale-in rounded-lg border border-line bg-surface p-2 text-fg shadow-md outline-none',
          className,
        )}
        {...props}
      >
        {children}
      </RadixPopover.Content>
    </RadixPopover.Portal>
  );
}
