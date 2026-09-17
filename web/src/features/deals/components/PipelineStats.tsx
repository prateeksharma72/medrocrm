import { Skeleton } from '@medro/design-system';
import { ArrowUpRight } from 'lucide-react';
import { useEffect, useState } from 'react';
import { useT } from '../../../shared/i18n/useT';
import { StageBars } from '../../reports/components/Visuals';
import { compactMoney, type Board } from '../api';

/**
 * The strip above the board: deals per stage as one smooth curve, the weighted
 * share of the pipeline as a half gauge that sweeps in, and the two numbers
 * people ask about first, counting up.
 */
export function PipelineStats({ board, onList }: { board: Board | undefined; onList: () => void }) {
  const t = useT();
  const total = Number(board?.totals.totalBase ?? 0);
  const share = total > 0 ? Math.round((Number(board?.totals.weightedBase ?? 0) / total) * 100) : 0;
  const shareShown = useCount(share);
  const countShown = useCount(board?.totals.count ?? 0);
  const totalShown = useCount(total);

  if (!board) return <Skeleton className="mx-6 h-32 rounded-xl" />;

  return (
    <section aria-label={t('deals.stats')} className="mx-6 grid grid-cols-1 divide-line overflow-hidden rounded-xl border border-line bg-surface sm:grid-cols-2 lg:grid-cols-[minmax(0,2fr)_repeat(3,minmax(0,1fr))] lg:divide-x">
      <div className="flex flex-col gap-3 px-5 py-4">
        <span className="text-sm text-fg-muted">{t('deals.stats.perStage')}</span>
        <StageBars stages={board.columns.map((column) => ({ key: column.stageId, label: column.name, value: column.count }))} />
      </div>

      <div className="flex items-center gap-4 whitespace-nowrap px-5 py-4">
        <Gauge value={share} />
        <Figure value={`${shareShown}%`} label={t('deals.stats.weighted')} />
      </div>

      <button type="button" onClick={onList} className="group px-5 py-4 text-left transition-colors duration-fast hover:bg-hover">
        <Figure value={String(countShown)} label={t('deals.stats.open')} arrow />
      </button>
      <button type="button" onClick={onList} className="group px-5 py-4 text-left transition-colors duration-fast hover:bg-hover">
        <Figure value={compactMoney(totalShown)} label={t('deals.stats.value')} arrow />
      </button>
    </section>
  );
}

function Figure({ value, label, arrow }: { value: string; label: string; arrow?: boolean }) {
  return (
    <span className="flex h-full flex-col justify-center gap-1">
      <span className="tabular text-3xl font-semibold tracking-tight text-fg">{value}</span>
      <span className="flex items-center gap-1 text-sm text-fg-muted">
        {label}
        {arrow ? <ArrowUpRight className="size-4 transition-transform duration-fast group-hover:-translate-y-0.5 group-hover:translate-x-0.5" aria-hidden /> : null}
      </span>
    </span>
  );
}

/** Eases from 0 to the target, on mount and whenever the target changes. */
function useCount(target: number, duration = 700): number {
  const [value, setValue] = useState(0);
  useEffect(() => {
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      setValue(target);
      return;
    }
    let frame = 0;
    const start = performance.now();
    const tick = (now: number) => {
      const progress = Math.min(1, (now - start) / duration);
      setValue(Math.round(target * (1 - Math.pow(1 - progress, 3))));
      if (progress < 1) frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [target, duration]);
  return value;
}

/** A half-circle gauge; the arc sweeps to the percentage. */
function Gauge({ value }: { value: number }) {
  const length = Math.PI * 40;
  const [shown, setShown] = useState(0);
  useEffect(() => {
    const frame = requestAnimationFrame(() => setShown(Math.min(100, value)));
    return () => cancelAnimationFrame(frame);
  }, [value]);
  return (
    <svg viewBox="0 0 100 56" className="h-14 w-24 shrink-0" aria-hidden>
      <path d="M10 50 A40 40 0 0 1 90 50" fill="none" className="text-fg-muted opacity-20" stroke="currentColor" strokeWidth="8" strokeLinecap="round" />
      <path
        d="M10 50 A40 40 0 0 1 90 50"
        fill="none"
        className="text-fg transition-[stroke-dasharray] duration-700 ease-out"
        stroke="currentColor"
        strokeWidth="8"
        strokeLinecap="round"
        strokeDasharray={`${(length * shown) / 100} ${length}`}
      />
    </svg>
  );
}
