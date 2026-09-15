import { Input, cn } from '@medro/design-system';
import { Pencil } from 'lucide-react';
import { useEffect, useRef, useState, type KeyboardEvent } from 'react';

/**
 * Click-to-edit text for record headers and detail rows.
 *
 * Enter or blur saves, Escape cancels. The save is expected to be an
 * optimistic mutation: the new value shows at once, and if the promise
 * rejects the draft falls back to the stored value (the mutation's own
 * rollback and error toast do the rest).
 */
export function InlineText({
  value,
  label,
  onSave,
  placeholder,
  disabled,
  className,
}: {
  value: string | null;
  label: string;
  onSave: (next: string | null) => Promise<unknown>;
  placeholder?: string;
  disabled?: boolean;
  className?: string;
}) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(value ?? '');
  const input = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (editing) {
      input.current?.focus();
      input.current?.select();
    } else {
      setDraft(value ?? '');
    }
  }, [editing, value]);

  const commit = () => {
    setEditing(false);
    const next = draft.trim() === '' ? null : draft.trim();
    if (next !== (value ?? null)) onSave(next).catch(() => setDraft(value ?? ''));
  };

  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'Enter') {
      event.preventDefault();
      commit();
    } else if (event.key === 'Escape') {
      // Escape cancels the edit only; it must not also close a surrounding drawer.
      event.preventDefault();
      event.stopPropagation();
      setDraft(value ?? '');
      setEditing(false);
    }
  };

  if (editing) {
    return (
      <Input
        ref={input}
        aria-label={label}
        value={draft}
        onChange={(event) => setDraft(event.target.value)}
        onBlur={commit}
        onKeyDown={onKeyDown}
        className={cn('h-8', className)}
      />
    );
  }

  if (disabled) {
    return <span className={cn('truncate', !value && 'text-fg-muted', className)}>{value ?? placeholder}</span>;
  }

  return (
    <button
      type="button"
      onClick={() => setEditing(true)}
      aria-label={`${label}: ${value ?? placeholder ?? ''}`}
      className={cn(
        'group -mx-1 inline-flex max-w-full items-center gap-1.5 rounded-sm px-1 text-left transition-colors duration-fast hover:bg-hover',
        className,
      )}
    >
      <span className={cn('truncate', !value && 'text-fg-muted')}>{value ?? placeholder}</span>
      <Pencil aria-hidden className="size-3 shrink-0 text-fg-muted opacity-0 transition-opacity duration-fast group-hover:opacity-100 group-focus-visible:opacity-100" />
    </button>
  );
}

/** The DataTable cell editor: same keys as InlineText, committing through the table's own optimistic path. */
export function CellTextEditor({ value, label, commit, cancel }: { value: unknown; label: string; commit: (next: unknown) => void; cancel: () => void }) {
  const [draft, setDraft] = useState(typeof value === 'string' ? value : '');
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => {
    input.current?.focus();
    input.current?.select();
  }, []);
  return (
    <Input
      ref={input}
      aria-label={label}
      value={draft}
      className="h-7"
      onChange={(event) => setDraft(event.target.value)}
      onBlur={() => commit(draft.trim())}
      onKeyDown={(event) => {
        if (event.key === 'Enter') {
          event.preventDefault();
          commit(draft.trim());
        } else if (event.key === 'Escape') {
          event.preventDefault();
          event.stopPropagation();
          cancel();
        }
      }}
    />
  );
}
