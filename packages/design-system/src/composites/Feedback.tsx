import * as RadixMenu from '@radix-ui/react-dropdown-menu';
import * as RadixToast from '@radix-ui/react-toast';
import { AlertTriangle, Check, CheckCircle2, Info, X, XCircle, type LucideIcon } from 'lucide-react';
import { createContext, useCallback, useContext, useMemo, useState, type ReactNode } from 'react';
import { IconButton } from '../primitives/Button.js';
import { Icon } from '../primitives/Icon.js';
import { Kbd } from '../primitives/Kbd.js';
import { cn } from '../utils/cn.js';

// --- Toast -----------------------------------------------------------------

export interface ToastOptions {
  readonly title: ReactNode;
  readonly description?: ReactNode;
  readonly tone?: 'info' | 'success' | 'warning' | 'danger';
  /** e.g. Undo, Retry. */
  readonly action?: { label: string; onClick: () => void };
  readonly durationMs?: number;
}

interface ToastItem extends ToastOptions {
  readonly id: number;
}

const ToastContext = createContext<((options: ToastOptions) => void) | null>(null);

const TOAST_ICON: Record<NonNullable<ToastOptions['tone']>, { icon: LucideIcon; className: string }> = {
  info: { icon: Info, className: 'text-info' },
  success: { icon: CheckCircle2, className: 'text-success' },
  warning: { icon: AlertTriangle, className: 'text-warning' },
  danger: { icon: XCircle, className: 'text-danger' },
};

export function ToastProvider({ children }: { children: ReactNode }) {
  const [toasts, setToasts] = useState<ToastItem[]>([]);
  const push = useCallback((options: ToastOptions) => {
    setToasts((current) => [...current.slice(-4), { ...options, id: Date.now() + Math.random() }]);
  }, []);

  return (
    <ToastContext.Provider value={push}>
      <RadixToast.Provider swipeDirection="right" duration={5000}>
        {children}
        {toasts.map((toast) => {
          const tone = TOAST_ICON[toast.tone ?? 'info'];
          return (
            <RadixToast.Root
              key={toast.id}
              duration={toast.durationMs ?? (toast.tone === 'danger' ? 8000 : 5000)}
              onOpenChange={(open) => {
                if (!open) setToasts((current) => current.filter((t) => t.id !== toast.id));
              }}
              className="floating flex w-full animate-scale-in items-start gap-3 p-3"
            >
              <Icon icon={tone.icon} size="md" className={tone.className} />
              <div className="min-w-0 flex-1">
                <RadixToast.Title className="text-sm font-medium text-fg">{toast.title}</RadixToast.Title>
                {toast.description ? <RadixToast.Description className="mt-0.5 text-sm text-fg-muted">{toast.description}</RadixToast.Description> : null}
              </div>
              {toast.action ? (
                <RadixToast.Action altText={toast.action.label} asChild>
                  <button type="button" className="text-sm font-medium text-fg-link hover:underline" onClick={toast.action.onClick}>
                    {toast.action.label}
                  </button>
                </RadixToast.Action>
              ) : null}
              <RadixToast.Close asChild>
                <IconButton icon={X} label="Dismiss" size="sm" tooltip={false} />
              </RadixToast.Close>
            </RadixToast.Root>
          );
        })}
        <RadixToast.Viewport className="fixed bottom-4 right-4 z-toast flex w-96 max-w-[calc(100vw-2rem)] flex-col gap-2 outline-none" />
      </RadixToast.Provider>
    </ToastContext.Provider>
  );
}

export function useToast(): (options: ToastOptions) => void {
  const push = useContext(ToastContext);
  if (!push) throw new Error('useToast must be used inside <ToastProvider>.');
  return push;
}

// --- Menu ------------------------------------------------------------------

export interface MenuItem {
  readonly key: string;
  readonly label: ReactNode;
  readonly icon?: LucideIcon;
  readonly shortcut?: string;
  readonly danger?: boolean;
  readonly disabled?: boolean;
  readonly checked?: boolean;
  readonly onSelect?: () => void;
  readonly separatorBefore?: boolean;
}

export function Menu({
  trigger,
  items,
  label,
  align = 'end',
  side = 'bottom',
}: {
  trigger: ReactNode;
  items: readonly MenuItem[];
  label?: ReactNode;
  align?: 'start' | 'center' | 'end';
  side?: 'top' | 'right' | 'bottom' | 'left';
}) {
  return (
    <RadixMenu.Root>
      <RadixMenu.Trigger asChild>{trigger}</RadixMenu.Trigger>
      <RadixMenu.Portal>
        <RadixMenu.Content
          align={align}
          side={side}
          sideOffset={side === 'right' ? 16 : 4}
          className="floating z-popover min-w-48 animate-scale-in p-1"
        >
          {label ? <RadixMenu.Label className="px-2 py-1.5 text-xs font-medium text-fg-muted">{label}</RadixMenu.Label> : null}
          {items.map((item) => (
            <div key={item.key}>
              {item.separatorBefore ? <RadixMenu.Separator className="my-1 h-px bg-line" /> : null}
              <RadixMenu.Item
                {...(item.disabled ? { disabled: true } : {})}
                onSelect={item.onSelect}
                className={cn(
                  'flex h-8 cursor-default select-none items-center gap-2 rounded-sm px-2 text-base outline-none data-[disabled]:opacity-50 data-[highlighted]:bg-hover',
                  item.danger ? 'text-danger-fg' : 'text-fg',
                )}
              >
                {item.checked !== undefined ? (
                  <Check className={cn('size-4', item.checked ? 'opacity-100' : 'opacity-0')} aria-hidden />
                ) : item.icon ? (
                  <Icon icon={item.icon} className={item.danger ? '' : 'text-fg-muted'} />
                ) : null}
                <span className="flex-1">{item.label}</span>
                {item.shortcut ? <Kbd>{item.shortcut}</Kbd> : null}
              </RadixMenu.Item>
            </div>
          ))}
        </RadixMenu.Content>
      </RadixMenu.Portal>
    </RadixMenu.Root>
  );
}

/** Hook-friendly memo of menu items so trigger re-renders do not rebuild the list. */
export function useMenuItems(factory: () => MenuItem[], deps: readonly unknown[]): MenuItem[] {
  // eslint-disable-next-line react-hooks/exhaustive-deps
  return useMemo(factory, deps);
}
