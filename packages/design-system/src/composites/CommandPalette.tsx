import * as RadixDialog from '@radix-ui/react-dialog';
import { Command } from 'cmdk';
import { CornerDownLeft, Search, type LucideIcon } from 'lucide-react';
import { useEffect, useState, type ReactNode } from 'react';
import { Icon, Spinner } from '../primitives/Icon.js';
import { Kbd } from '../primitives/Kbd.js';

export interface CommandItem {
  readonly id: string;
  readonly label: string;
  readonly group: string;
  readonly icon?: LucideIcon;
  readonly hint?: string;
  readonly shortcut?: string;
  readonly keywords?: readonly string[];
  readonly onSelect: () => void;
}

export interface CommandPaletteProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  /** Static navigation and actions, filtered locally. */
  readonly items: readonly CommandItem[];
  /** Live record results from the search API, shown above the static groups. */
  readonly results?: readonly CommandItem[];
  readonly onQueryChange?: (query: string) => void;
  readonly searching?: boolean;
  readonly placeholder?: string;
  readonly footer?: ReactNode;
}

/** Registers Ctrl/Cmd+K globally. "/" is handled by the app shell (it focuses search). */
export function useCommandPaletteShortcut(setOpen: (updater: (open: boolean) => boolean) => void) {
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') {
        event.preventDefault();
        setOpen((open) => !open);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [setOpen]);
}

export function CommandPalette({
  open,
  onOpenChange,
  items,
  results = [],
  onQueryChange,
  searching,
  placeholder = 'Search records or type a command…',
  footer,
}: CommandPaletteProps) {
  const [query, setQuery] = useState('');
  useEffect(() => {
    if (!open) setQuery('');
  }, [open]);

  const groups = new Map<string, CommandItem[]>();
  for (const item of [...results, ...items]) {
    const list = groups.get(item.group) ?? [];
    list.push(item);
    groups.set(item.group, list);
  }

  return (
    <RadixDialog.Root open={open} onOpenChange={onOpenChange}>
      <RadixDialog.Portal>
        <RadixDialog.Overlay className="fixed inset-0 z-command animate-fade-in bg-overlay" />
        <RadixDialog.Content
          aria-describedby={undefined}
          className="fixed left-1/2 top-[14vh] z-command w-[calc(100vw-2rem)] max-w-xl -translate-x-1/2 animate-scale-in overflow-hidden rounded-lg border border-line bg-surface shadow-lg outline-none"
        >
          <RadixDialog.Title className="sr-only">Command palette</RadixDialog.Title>
          <Command label="Command palette" shouldFilter loop>
            <div className="flex h-12 items-center gap-2 border-b border-line px-3">
              <Icon icon={Search} size="md" className="text-fg-muted" />
              <Command.Input
                value={query}
                onValueChange={(next) => {
                  setQuery(next);
                  onQueryChange?.(next);
                }}
                placeholder={placeholder}
                className="h-full flex-1 bg-transparent text-md outline-none placeholder:text-fg-muted"
              />
              {searching ? <Spinner /> : <Kbd>Esc</Kbd>}
            </div>
            <Command.List className="max-h-96 overflow-y-auto p-1.5">
              <Command.Empty className="px-3 py-6 text-center text-sm text-fg-muted">No results for “{query}”</Command.Empty>
              {[...groups.entries()].map(([group, list]) => (
                <Command.Group
                  key={group}
                  heading={group}
                  className="[&_[cmdk-group-heading]]:px-2 [&_[cmdk-group-heading]]:pb-1 [&_[cmdk-group-heading]]:pt-2 [&_[cmdk-group-heading]]:text-xs [&_[cmdk-group-heading]]:font-medium [&_[cmdk-group-heading]]:text-fg-muted"
                >
                  {list.map((item) => (
                    <Command.Item
                      key={item.id}
                      value={`${item.label} ${item.hint ?? ''} ${(item.keywords ?? []).join(' ')} ${item.id}`}
                      onSelect={() => {
                        item.onSelect();
                        onOpenChange(false);
                      }}
                      className="group flex h-9 cursor-default items-center gap-2.5 rounded-md px-2 text-base text-fg aria-selected:bg-hover"
                    >
                      {item.icon ? <Icon icon={item.icon} className="text-fg-muted" /> : null}
                      <span className="truncate">{item.label}</span>
                      {item.hint ? <span className="truncate text-sm text-fg-muted">{item.hint}</span> : null}
                      <span className="ml-auto flex items-center gap-1">
                        {item.shortcut ? <Kbd>{item.shortcut}</Kbd> : null}
                        <CornerDownLeft className="size-3 text-fg-muted opacity-0 group-aria-selected:opacity-100" aria-hidden />
                      </span>
                    </Command.Item>
                  ))}
                </Command.Group>
              ))}
            </Command.List>
            <div className="flex items-center gap-3 border-t border-line px-3 py-2 text-xs text-fg-muted">
              <span className="flex items-center gap-1">
                <Kbd>↑</Kbd>
                <Kbd>↓</Kbd> navigate
              </span>
              <span className="flex items-center gap-1">
                <Kbd>↵</Kbd> open
              </span>
              <span className="ml-auto">{footer}</span>
            </div>
          </Command>
        </RadixDialog.Content>
      </RadixDialog.Portal>
    </RadixDialog.Root>
  );
}
