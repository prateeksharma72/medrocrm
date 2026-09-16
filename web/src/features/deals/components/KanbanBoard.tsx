import { Avatar, Menu, Skeleton, cn, type MenuItem } from '@medro/design-system';
import { DndContext, DragOverlay, KeyboardSensor, PointerSensor, closestCorners, useDraggable, useDroppable, useSensor, useSensors, type DragEndEvent, type DragStartEvent } from '@dnd-kit/core';
import { Link } from '@tanstack/react-router';
import { CalendarDays, GripVertical, MoreHorizontal } from 'lucide-react';
import { useMemo, useState } from 'react';
import { useT } from '../../../shared/i18n/useT';
import { useDirectory } from '../../leads/components/cells';
import { compactMoney, money, type Board, type BoardCard, type BoardColumn, type Stage } from '../api';
import { ForecastDot, StaleBadge } from './cells';

/**
 * The Kanban board (FR-04.3).
 *
 * Dragging is the fast path, not the only one: every card carries a "Move to"
 * menu, so the board is fully usable from the keyboard and by anyone who does
 * not drag. A drop reports the target stage to the caller, which moves the deal
 * optimistically and opens the exit-criteria dialog when the stage refuses it.
 */
export function KanbanBoard({
  board,
  stages,
  loading,
  onMove,
}: {
  board: Board | undefined;
  stages: readonly Stage[];
  loading: boolean;
  onMove: (card: BoardCard, stage: Stage) => void;
}) {
  const t = useT();
  const [dragging, setDragging] = useState<BoardCard | null>(null);
  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 6 } }), useSensor(KeyboardSensor));

  const stageByKey = useMemo(() => new Map(stages.map((stage) => [stage.key, stage])), [stages]);
  const cardsById = useMemo(
    () => new Map((board?.columns ?? []).flatMap((column) => column.cards).map((card) => [card.id, card])),
    [board],
  );

  const onDragStart = (event: DragStartEvent) => setDragging(cardsById.get(String(event.active.id)) ?? null);
  const onDragEnd = (event: DragEndEvent) => {
    setDragging(null);
    const card = cardsById.get(String(event.active.id));
    const stage = event.over ? stageByKey.get(String(event.over.id)) : undefined;
    if (!card || !stage) return;
    const from = board?.columns.find((column) => column.cards.some((entry) => entry.id === card.id));
    if (from?.key === stage.key) return;
    onMove(card, stage);
  };

  if (loading && !board) {
    return (
      <div className="relative flex h-full gap-4 overflow-x-auto px-6 pb-6 pt-1">
        {Array.from({ length: 5 }, (_, index) => (
          <div key={index} className="flex w-72 shrink-0 flex-col gap-2">
            <Skeleton className="h-10" />
            <Skeleton className="h-24" />
            <Skeleton className="h-24" />
          </div>
        ))}
      </div>
    );
  }

  return (
    <DndContext
      sensors={sensors}
      collisionDetection={closestCorners}
      onDragStart={onDragStart}
      onDragEnd={onDragEnd}
      onDragCancel={() => setDragging(null)}
      accessibility={{
        announcements: {
          onDragStart: ({ active }) => t('deals.dnd.start', { deal: cardsById.get(String(active.id))?.name ?? '' }),
          onDragOver: ({ over }) => (over ? t('deals.dnd.over', { stage: stageByKey.get(String(over.id))?.name ?? '' }) : ''),
          onDragEnd: ({ over }) => (over ? t('deals.dnd.end', { stage: stageByKey.get(String(over.id))?.name ?? '' }) : t('deals.dnd.cancel')),
          onDragCancel: () => t('deals.dnd.cancel'),
        },
      }}
    >
      <div className="edge-fade-x relative flex h-full gap-4 overflow-x-auto px-6 pb-6 pt-1" role="list" aria-label={t('deals.board')}>
        {(board?.columns ?? []).map((column) => (
          <Column key={column.stageId} column={column} stages={stages} onMove={onMove} />
        ))}
      </div>
      <DragOverlay dropAnimation={null}>{dragging ? <Card card={dragging} stages={stages} onMove={onMove} overlay /> : null}</DragOverlay>
    </DndContext>
  );
}

function Column({ column, stages, onMove }: { column: BoardColumn; stages: readonly Stage[]; onMove: (card: BoardCard, stage: Stage) => void }) {
  const t = useT();
  const { setNodeRef, isOver } = useDroppable({ id: column.key });

  return (
    <section
      role="listitem"
      aria-label={t('deals.column.aria', { stage: column.name, count: column.count })}
      className="glass-2 isolate flex w-72 shrink-0 flex-col overflow-hidden"
    >
      <header className="glass-sticky sticky top-0 z-sticky rounded-t-lg border-b border-line px-4 py-3">
        <div className="flex items-baseline justify-between gap-2">
          <h3 className="truncate text-sm font-semibold text-fg">{column.name}</h3>
          <span className="glass-flat tabular rounded-full px-2 py-0.5 text-xs font-medium text-fg-secondary">{column.count}</span>
        </div>
        <p className="tabular mt-0.5 flex items-baseline justify-between gap-2 text-xs text-fg-muted">
          <span>{compactMoney(column.totalBase)}</span>
          <span title={t('deals.column.weighted')}>{t('deals.column.weightedShort', { amount: compactMoney(column.weightedBase) })}</span>
        </p>
      </header>
      <div ref={setNodeRef} className={cn('flex min-h-24 flex-1 flex-col gap-2 p-3 transition-colors duration-fast', isOver && 'bg-selected')}>
        {column.cards.map((card) => (
          <Card key={card.id} card={card} stages={stages} onMove={onMove} />
        ))}
        {column.cards.length === 0 ? (
          <p className="flex min-h-24 items-center justify-center rounded-lg border border-dashed border-line-strong px-3 py-6 text-center text-xs text-fg-muted">
            {t('deals.column.empty')}
          </p>
        ) : null}
        {column.count > column.cards.length ? (
          <p className="px-1 pb-1 text-center text-xs text-fg-muted">{t('deals.column.more', { count: column.count - column.cards.length })}</p>
        ) : null}
      </div>
    </section>
  );
}

function Card({ card, stages, onMove, overlay }: { card: BoardCard; stages: readonly Stage[]; onMove: (card: BoardCard, stage: Stage) => void; overlay?: boolean }) {
  const t = useT();
  const people = useDirectory();
  const { attributes, listeners, setNodeRef, isDragging } = useDraggable({ id: card.id, disabled: overlay });
  const owner = people.get(card.ownerId)?.fullName;

  const moves: MenuItem[] = stages.map((stage) => ({
    key: stage.key,
    label: stage.name,
    onSelect: () => onMove(card, stage),
  }));

  return (
    <article
      ref={setNodeRef}
      className={cn(
        'group rounded-lg border border-glass-highlight bg-surface/70 p-3 backdrop-blur-sm',
        'transition-[transform,box-shadow] duration-fast hover:-translate-y-0.5 hover:shadow-md',
        isDragging && 'opacity-40',
        overlay && 'scale-[1.02] shadow-lg',
      )}
    >
      <div className="flex items-start gap-1">
        {/* The drag handle carries dnd-kit's role and listeners. On the card
            itself they would make an interactive element wrapping a link and a
            menu — the nested-interactive failure axe reports. */}
        <button
          type="button"
          {...attributes}
          {...listeners}
          aria-label={t('deals.card.drag', { deal: card.name })}
          className="-ml-1 mt-0.5 w-0 shrink-0 cursor-grab overflow-hidden rounded-sm text-fg-muted opacity-0 transition-all duration-fast hover:bg-hover group-hover:w-5 group-hover:p-0.5 group-hover:opacity-100 focus-visible:w-5 focus-visible:p-0.5 focus-visible:opacity-100"
        >
          <GripVertical className="size-4" aria-hidden />
        </button>
        <Link to="/deals/$dealId" params={{ dealId: card.id }} className="min-w-0 flex-1 truncate text-sm font-medium text-fg hover:text-fg-link hover:underline">
          {card.name}
        </Link>
        <Menu
          items={moves}
          label={t('deals.card.moveTo')}
          trigger={
            <button
              type="button"
              aria-label={t('deals.card.actions', { deal: card.name })}
              className="rounded-sm p-0.5 text-fg-muted opacity-0 transition-opacity duration-fast hover:bg-hover group-hover:opacity-100 focus-visible:opacity-100"
            >
              <MoreHorizontal className="size-4" aria-hidden />
            </button>
          }
        />
      </div>

      <p className="tabular mt-1.5 text-base font-semibold text-fg">{money(card.amount, card.currency)}</p>

      <div className="mt-2 flex items-center justify-between gap-2">
        <span className="flex items-center gap-1.5">
          <ForecastDot category={card.forecastCategory} />
          <span className="tabular text-xs text-fg-muted">{t('deals.card.probability', { probability: card.probability })}</span>
        </span>
        {card.expectedClose ? (
          <span className="tabular flex items-center gap-1 text-xs text-fg-muted">
            <CalendarDays className="size-3" aria-hidden />
            {t.date(card.expectedClose, { day: 'numeric', month: 'short' })}
          </span>
        ) : null}
      </div>

      <div className="mt-2 flex items-center justify-between gap-2">
        {owner ? <Avatar name={owner} size="xs" /> : <span />}
        {card.stale ? <StaleBadge /> : null}
      </div>
    </article>
  );
}
