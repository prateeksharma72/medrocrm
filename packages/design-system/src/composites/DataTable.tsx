import {
  flexRender,
  getCoreRowModel,
  useReactTable,
  type Cell,
  type ColumnDef,
  type ColumnOrderState,
  type ColumnPinningState,
  type ColumnSizingState,
  type Header,
  type OnChangeFn,
  type Row,
  type RowSelectionState,
  type SortingState,
} from '@tanstack/react-table';
import { useVirtualizer } from '@tanstack/react-virtual';
import { ArrowDown, ArrowUp, GripVertical, X } from 'lucide-react';
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent,
  type ReactNode,
} from 'react';
import { IconButton } from '../primitives/Button.js';
import { Icon } from '../primitives/Icon.js';
import { Checkbox } from '../primitives/Input.js';
import { Skeleton } from '../primitives/Kbd.js';
import { cn } from '../utils/cn.js';

/**
 * DataTable (TAD 4.3): virtualised rows, column resize / reorder / pin, inline
 * edit, row selection with a bulk bar, J/K row navigation, ARIA grid.
 *
 * Server-driven: sorting is reported, not performed, because the API sorts with
 * keyset pagination. `onEndReached` loads the next cursor page as the user
 * scrolls. Inline edits call `onCellEdit`, which the caller implements as an
 * optimistic mutation — the table shows the new value immediately and reverts
 * if the promise rejects.
 */
export interface DataTableColumnMeta {
  readonly align?: 'left' | 'right';
  /** Renders an editor in place of the cell; return the new value on commit. */
  readonly editor?: (props: { value: unknown; commit: (next: unknown) => void; cancel: () => void }) => ReactNode;
  readonly numeric?: boolean;
}

declare module '@tanstack/react-table' {
  // Module augmentation must be an interface; it adds members through the extends.
  // eslint-disable-next-line @typescript-eslint/no-unused-vars, @typescript-eslint/no-empty-object-type
  interface ColumnMeta<TData, TValue> extends DataTableColumnMeta {}
}

export interface DataTableProps<T> {
  readonly data: readonly T[];
  readonly columns: ColumnDef<T, unknown>[];
  readonly getRowId: (row: T) => string;
  readonly loading?: boolean;
  readonly fetchingMore?: boolean;
  readonly onEndReached?: () => void;
  readonly onRowOpen?: (row: T) => void;
  readonly sorting?: SortingState;
  readonly onSortingChange?: OnChangeFn<SortingState>;
  readonly selectable?: boolean;
  readonly rowSelection?: RowSelectionState;
  readonly onRowSelectionChange?: OnChangeFn<RowSelectionState>;
  readonly bulkActions?: (selectedIds: string[], clear: () => void) => ReactNode;
  readonly onCellEdit?: (row: T, columnId: string, value: unknown) => Promise<void>;
  readonly empty?: ReactNode;
  readonly ariaLabel: string;
  /** Persisted per view by the caller (URL or local storage). */
  readonly columnSizing?: ColumnSizingState;
  readonly onColumnSizingChange?: OnChangeFn<ColumnSizingState>;
  readonly columnOrder?: ColumnOrderState;
  readonly onColumnOrderChange?: OnChangeFn<ColumnOrderState>;
  readonly columnPinning?: ColumnPinningState;
  readonly className?: string;
  /** Row id to highlight, e.g. the one open in the quick-view drawer. */
  readonly activeRowId?: string | null;
}

const SELECT_COLUMN = '__select';

export function DataTable<T>({
  data,
  columns,
  getRowId,
  loading,
  fetchingMore,
  onEndReached,
  onRowOpen,
  sorting,
  onSortingChange,
  selectable,
  rowSelection: controlledSelection,
  onRowSelectionChange,
  bulkActions,
  onCellEdit,
  empty,
  ariaLabel,
  columnSizing: controlledSizing,
  onColumnSizingChange,
  columnOrder: controlledOrder,
  onColumnOrderChange,
  columnPinning,
  className,
  activeRowId,
}: DataTableProps<T>) {
  const [localSelection, setLocalSelection] = useState<RowSelectionState>({});
  const [localSizing, setLocalSizing] = useState<ColumnSizingState>({});
  const [localOrder, setLocalOrder] = useState<ColumnOrderState>([]);
  const [focusedIndex, setFocusedIndex] = useState<number>(-1);
  const [editing, setEditing] = useState<{ rowId: string; columnId: string } | null>(null);
  const [overrides, setOverrides] = useState<Record<string, unknown>>({});
  const [dragColumn, setDragColumn] = useState<string | null>(null);

  const rowSelection = controlledSelection ?? localSelection;
  const setRowSelection = onRowSelectionChange ?? setLocalSelection;

  const allColumns = useMemo<ColumnDef<T, unknown>[]>(() => {
    if (!selectable) return columns;
    return [
      {
        id: SELECT_COLUMN,
        size: 40,
        enableResizing: false,
        enableSorting: false,
        header: ({ table }) => (
          <Checkbox
            aria-label="Select all rows"
            checked={table.getIsAllRowsSelected() ? true : table.getIsSomeRowsSelected() ? 'indeterminate' : false}
            onCheckedChange={(checked) => table.toggleAllRowsSelected(checked === true)}
          />
        ),
        cell: ({ row }) => (
          <Checkbox
            aria-label="Select row"
            checked={row.getIsSelected()}
            onCheckedChange={(checked) => row.toggleSelected(checked === true)}
            onClick={(event) => event.stopPropagation()}
          />
        ),
      },
      ...columns,
    ];
  }, [columns, selectable]);

  const table = useReactTable<T>({
    data: data as T[],
    columns: allColumns,
    getRowId,
    getCoreRowModel: getCoreRowModel(),
    manualSorting: true,
    enableRowSelection: Boolean(selectable),
    columnResizeMode: 'onChange',
    state: {
      rowSelection,
      columnSizing: controlledSizing ?? localSizing,
      columnOrder: controlledOrder ?? localOrder,
      ...(sorting ? { sorting } : {}),
      columnPinning: { left: selectable ? [SELECT_COLUMN, ...(columnPinning?.left ?? [])] : (columnPinning?.left ?? []), right: columnPinning?.right ?? [] },
    },
    onRowSelectionChange: setRowSelection,
    onColumnSizingChange: onColumnSizingChange ?? setLocalSizing,
    onColumnOrderChange: onColumnOrderChange ?? setLocalOrder,
    ...(onSortingChange ? { onSortingChange } : {}),
  });

  const rows = table.getRowModel().rows;
  const scrollRef = useRef<HTMLDivElement>(null);
  const rowHeight = useRowHeight(scrollRef);

  const virtualizer = useVirtualizer({
    count: rows.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: () => rowHeight,
    overscan: 12,
  });

  // Infinite scroll: ask for the next cursor page near the end.
  const virtualItems = virtualizer.getVirtualItems();
  const lastIndex = virtualItems[virtualItems.length - 1]?.index ?? -1;
  useEffect(() => {
    if (onEndReached && !fetchingMore && lastIndex >= rows.length - 10 && rows.length > 0) onEndReached();
  }, [lastIndex, rows.length, onEndReached, fetchingMore]);

  const selectedIds = Object.keys(rowSelection).filter((id) => rowSelection[id]);
  const clearSelection = useCallback(() => setRowSelection({}), [setRowSelection]);

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (editing) return;
    const target = event.target as HTMLElement;
    if (target.closest('input,textarea,select,[contenteditable=true]')) return;
    if (event.key === 'j' || event.key === 'ArrowDown') {
      event.preventDefault();
      const next = Math.min(rows.length - 1, focusedIndex + 1);
      setFocusedIndex(next);
      virtualizer.scrollToIndex(next, { align: 'auto' });
    } else if (event.key === 'k' || event.key === 'ArrowUp') {
      event.preventDefault();
      const next = Math.max(0, focusedIndex - 1);
      setFocusedIndex(next);
      virtualizer.scrollToIndex(next, { align: 'auto' });
    } else if ((event.key === 'Enter' || event.key === 'o') && focusedIndex >= 0) {
      const row = rows[focusedIndex];
      if (row) onRowOpen?.(row.original);
    } else if (event.key === 'x' && selectable && focusedIndex >= 0) {
      rows[focusedIndex]?.toggleSelected();
    } else if (event.key === 'Escape' && selectedIds.length) {
      clearSelection();
    }
  };

  const commitEdit = async (row: Row<T>, columnId: string, value: unknown) => {
    const key = `${row.id}:${columnId}`;
    setEditing(null);
    if (!onCellEdit) return;
    setOverrides((current) => ({ ...current, [key]: value }));
    try {
      await onCellEdit(row.original, columnId, value);
    } finally {
      // On success the refetched data carries the value; on failure the caller
      // toasts and the original value shows again. Either way the override goes.
      setOverrides((current) => {
        const { [key]: _removed, ...rest } = current;
        return rest;
      });
    }
  };

  const headerGroups = table.getHeaderGroups();
  const totalWidth = table.getTotalSize();

  return (
    <div className={cn('relative flex min-h-0 flex-1 flex-col', className)}>
      <div
        ref={scrollRef}
        role="grid"
        aria-label={ariaLabel}
        aria-rowcount={rows.length}
        aria-multiselectable={selectable || undefined}
        tabIndex={0}
        onKeyDown={onKeyDown}
        className="relative min-h-0 flex-1 overflow-auto text-sm outline-none focus-visible:outline-none"
      >
        <div style={{ width: totalWidth, minWidth: '100%' }}>
          {/* Header */}
          <div role="rowgroup" className="sticky top-0 z-sticky border-b border-line bg-canvas">
            {headerGroups.map((group) => (
              <div role="row" key={group.id} className="flex">
                {group.headers.map((header) => (
                  <HeaderCell
                    key={header.id}
                    header={header}
                    dragging={dragColumn === header.column.id}
                    onDragStart={() => setDragColumn(header.column.id)}
                    onDrop={() => {
                      if (!dragColumn || dragColumn === header.column.id) return;
                      const order = table.getState().columnOrder.length
                        ? [...table.getState().columnOrder]
                        : table.getAllLeafColumns().map((c) => c.id);
                      const from = order.indexOf(dragColumn);
                      const to = order.indexOf(header.column.id);
                      order.splice(to, 0, ...order.splice(from, 1));
                      table.setColumnOrder(order);
                      setDragColumn(null);
                    }}
                  />
                ))}
              </div>
            ))}
          </div>

          {/* Body */}
          <div role="rowgroup" style={{ height: loading ? undefined : virtualizer.getTotalSize(), position: 'relative' }}>
            {loading
              ? Array.from({ length: 12 }, (_, i) => (
                  <div key={i} role="row" className="flex h-row items-center border-b border-line-subtle">
                    {table.getVisibleLeafColumns().map((column) => (
                      <div key={column.id} role="gridcell" className="px-3" style={{ width: column.getSize() }}>
                        <Skeleton className="h-3 w-3/4" />
                      </div>
                    ))}
                  </div>
                ))
              : virtualItems.map((item) => {
                  const row = rows[item.index];
                  if (!row) return null;
                  const active = row.id === activeRowId;
                  return (
                    <div
                      key={row.id}
                      role="row"
                      aria-rowindex={item.index + 1}
                      aria-selected={row.getIsSelected() || undefined}
                      data-focused={item.index === focusedIndex || undefined}
                      tabIndex={-1}
                      onKeyDown={(event) => {
                        if (event.key === 'Enter') onRowOpen?.(row.original);
                      }}
                      onClick={() => {
                        setFocusedIndex(item.index);
                        onRowOpen?.(row.original);
                      }}
                      className={cn(
                        'group absolute left-0 top-0 flex h-row w-full cursor-default items-center border-b border-line-subtle bg-surface transition-colors duration-fast hover:bg-hover',
                        row.getIsSelected() && 'bg-selected hover:bg-selected',
                        active && 'bg-selected',
                        item.index === focusedIndex && 'shadow-[inset_2px_0_0_var(--color-border-focus)]',
                      )}
                      style={{ transform: `translateY(${item.start}px)` }}
                    >
                      {row.getVisibleCells().map((cell) => (
                        <BodyCell
                          key={cell.id}
                          cell={cell}
                          override={overrides[`${row.id}:${cell.column.id}`]}
                          hasOverride={`${row.id}:${cell.column.id}` in overrides}
                          editing={editing?.rowId === row.id && editing.columnId === cell.column.id}
                          onStartEdit={() => setEditing({ rowId: row.id, columnId: cell.column.id })}
                          onCommit={(value) => void commitEdit(row, cell.column.id, value)}
                          onCancel={() => setEditing(null)}
                        />
                      ))}
                    </div>
                  );
                })}
          </div>

          {!loading && rows.length === 0 ? <div className="bg-surface">{empty}</div> : null}
          {fetchingMore ? (
            <div className="flex h-row items-center gap-2 px-3 text-sm text-fg-muted">
              <Skeleton className="h-3 w-40" />
            </div>
          ) : null}
        </div>
      </div>

      {selectable && selectedIds.length > 0 && bulkActions ? (
        <div
          role="region"
          aria-label="Bulk actions"
          className="absolute inset-x-0 bottom-4 z-sticky mx-auto flex w-fit animate-scale-in items-center gap-2 rounded-lg border border-line bg-surface px-2 py-1.5 shadow-lg"
        >
          <span className="tabular px-2 text-sm font-medium" aria-live="polite">
            {selectedIds.length} selected
          </span>
          <span className="h-5 w-px bg-line" aria-hidden />
          {bulkActions(selectedIds, clearSelection)}
          <IconButton icon={X} label="Clear selection" size="sm" shortcut="Esc" onClick={clearSelection} />
        </div>
      ) : null}
    </div>
  );
}

function HeaderCell<T>({
  header,
  dragging,
  onDragStart,
  onDrop,
}: {
  header: Header<T, unknown>;
  dragging: boolean;
  onDragStart: () => void;
  onDrop: () => void;
}) {
  const column = header.column;
  const sorted = column.getIsSorted();
  const canSort = column.getCanSort() && column.id !== SELECT_COLUMN;
  const pinned = column.getIsPinned();
  const align = column.columnDef.meta?.align ?? (column.columnDef.meta?.numeric ? 'right' : 'left');
  return (
    <div
      role="columnheader"
      tabIndex={-1}
      aria-sort={sorted === 'asc' ? 'ascending' : sorted === 'desc' ? 'descending' : undefined}
      draggable={column.id !== SELECT_COLUMN}
      onDragStart={onDragStart}
      onDragOver={(event) => event.preventDefault()}
      onDrop={onDrop}
      className={cn(
        'group/header relative flex h-9 shrink-0 items-center gap-1 px-3 text-xs font-medium text-fg-muted',
        align === 'right' && 'justify-end',
        pinned && 'sticky z-10 bg-canvas',
        dragging && 'opacity-50',
      )}
      style={{ width: header.getSize(), ...(pinned === 'left' ? { left: column.getStart('left') } : {}) } as CSSProperties}
    >
      {column.id !== SELECT_COLUMN ? <GripVertical className="size-3 shrink-0 cursor-grab opacity-0 group-hover/header:opacity-60" aria-hidden /> : null}
      {header.isPlaceholder ? null : canSort ? (
        <button type="button" className="flex min-w-0 items-center gap-1 hover:text-fg" onClick={column.getToggleSortingHandler()}>
          <span className="truncate">{flexRender(column.columnDef.header, header.getContext())}</span>
          {sorted ? <Icon icon={sorted === 'asc' ? ArrowUp : ArrowDown} className="size-3" /> : null}
        </button>
      ) : (
        <span className="truncate">{flexRender(column.columnDef.header, header.getContext())}</span>
      )}
      {column.getCanResize() ? (
        <button
          type="button"
          tabIndex={-1}
          aria-label={`Resize ${column.id} column`}
          onMouseDown={header.getResizeHandler()}
          onTouchStart={header.getResizeHandler()}
          onKeyDown={(event) => {
            // Keyboard resizing, 16px per press — the pointer handle is not the only way.
            if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
            event.preventDefault();
            const delta = event.key === 'ArrowLeft' ? -16 : 16;
            header.getContext().table.setColumnSizing((sizes) => ({ ...sizes, [column.id]: Math.max(60, column.getSize() + delta) }));
          }}
          className={cn(
            'absolute right-0 top-1.5 h-6 w-1 cursor-col-resize rounded-full bg-line-strong opacity-0 transition-opacity duration-fast group-hover/header:opacity-100',
            column.getIsResizing() && 'bg-brand-500 opacity-100',
          )}
        />
      ) : null}
    </div>
  );
}

function BodyCell<T>({
  cell,
  override,
  hasOverride,
  editing,
  onStartEdit,
  onCommit,
  onCancel,
}: {
  cell: Cell<T, unknown>;
  override: unknown;
  hasOverride: boolean;
  editing: boolean;
  onStartEdit: () => void;
  onCommit: (value: unknown) => void;
  onCancel: () => void;
}) {
  const meta = cell.column.columnDef.meta;
  const pinned = cell.column.getIsPinned();
  const align = meta?.align ?? (meta?.numeric ? 'right' : 'left');
  const editor = meta?.editor;
  const context = cell.getContext();
  const displayContext = hasOverride ? { ...context, getValue: () => override } : context;

  return (
    <div
      role="gridcell"
      tabIndex={-1}
      onKeyDown={
        editor
          ? (event) => {
              if (event.key === 'Enter' || event.key === 'F2') onStartEdit();
            }
          : undefined
      }
      onDoubleClick={editor ? onStartEdit : undefined}
      onClick={
        editor
          ? (event) => {
              event.stopPropagation();
              onStartEdit();
            }
          : undefined
      }
      className={cn(
        'flex h-full shrink-0 items-center overflow-hidden px-3 text-fg',
        align === 'right' && 'justify-end',
        meta?.numeric && 'tabular',
        editor && 'cursor-text hover:bg-inset',
        pinned && 'sticky z-10 bg-inherit',
      )}
      style={{ width: cell.column.getSize(), ...(pinned === 'left' ? { left: cell.column.getStart('left') } : {}) } as CSSProperties}
    >
      {editing && editor
        ? editor({ value: hasOverride ? override : cell.getValue(), commit: onCommit, cancel: onCancel })
        : flexRender(cell.column.columnDef.cell, displayContext as typeof context)}
    </div>
  );
}

/** Reads the density token so the virtualiser's estimate matches the rendered row. */
function useRowHeight(ref: React.RefObject<HTMLElement | null>): number {
  const [height, setHeight] = useState(44);
  useEffect(() => {
    const read = () => {
      const value = parseFloat(getComputedStyle(ref.current ?? document.documentElement).getPropertyValue('--row-height'));
      if (value) setHeight(value);
    };
    read();
    const observer = new MutationObserver(read);
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ['data-density'] });
    return () => observer.disconnect();
  }, [ref]);
  return height;
}

export type { ColumnDef, RowSelectionState, SortingState };
