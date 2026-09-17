import { cn } from '@medro/design-system';
import { useEffect, useState } from 'react';

/** 0 on the first paint, the real value on the next — so bars grow in instead of appearing. */
function useArrived<T>(value: T, initial: T): T {
  const [shown, setShown] = useState(initial);
  useEffect(() => {
    const frame = requestAnimationFrame(() => setShown(value));
    return () => cancelAnimationFrame(frame);
  }, [value]);
  return shown;
}

const TICKS = 36;

/** A row of thin ticks; the filled share is the percentage. Reads like an instrument, not a blob. */
export function TickMeter({ percent, tone }: { percent: number; tone?: 'danger' | undefined }) {
  const target = Math.round((Math.max(0, Math.min(100, percent)) / 100) * TICKS);
  const filled = useArrived(target, 0);
  return (
    <div className="flex h-9 items-stretch gap-0.5" aria-hidden>
      {Array.from({ length: TICKS }, (_, index) => (
        <span
          key={index}
          className={cn(
            'flex-1 rounded-full transition-colors duration-base ease-out',
            index < filled ? (tone === 'danger' ? 'bg-danger' : 'bg-fg') : 'bg-inset',
          )}
          style={{ transitionDelay: `${index * 14}ms` }}
        />
      ))}
    </div>
  );
}

/** Two or three parts of one whole, side by side, each with its own label. */
export function SplitBar({ parts }: { parts: ReadonlyArray<{ label: string; value: number; tone: 'fg' | 'muted' | 'danger' }> }) {
  const total = parts.reduce((sum, part) => sum + part.value, 0) || 1;
  const arrived = useArrived(true, false);
  const TONE = { fg: 'bg-fg', muted: 'bg-brand-200', danger: 'bg-danger' } as const;
  return (
    <div className="flex flex-col gap-2.5">
      <div className="flex h-2.5 gap-1 overflow-hidden" aria-hidden>
        {parts.map((part) => (
          <span
            key={part.label}
            className={cn('rounded-full transition-[flex-grow] duration-700 ease-out', TONE[part.tone])}
            style={{ flexGrow: arrived ? Math.max(part.value / total, 0.02) : 0.001, flexBasis: 0 }}
          />
        ))}
      </div>
      <ul className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-fg-muted">
        {parts.map((part) => (
          <li key={part.label} className="flex items-center gap-1.5">
            <span aria-hidden className={cn('size-2 rounded-full', TONE[part.tone])} />
            <span className="tabular font-medium text-fg">{part.value.toLocaleString('en-IN')}</span>
            {part.label}
          </li>
        ))}
      </ul>
    </div>
  );
}

/** Horizontal comparison rows: a total track with the weighted share drawn inside it. */
export function CompareRows({
  rows,
  format,
}: {
  rows: ReadonlyArray<{ label: string; total: number; inner: number }>;
  format: (value: number) => string;
}) {
  const max = Math.max(1, ...rows.map((row) => row.total));
  const arrived = useArrived(true, false);
  return (
    <ul className="flex flex-col gap-6">
      {rows.map((row) => (
        <li key={row.label} className="flex flex-col gap-2.5">
          <div className="flex items-baseline justify-between gap-3">
            <span className="text-sm font-medium text-fg">{row.label}</span>
            <span className="tabular text-sm text-fg-muted">
              <span className="font-semibold text-fg">{format(row.total)}</span> · {format(row.inner)}
            </span>
          </div>
          <div className="relative h-3 overflow-hidden rounded-full bg-subtle" aria-hidden>
            <span className="absolute inset-y-0 left-0 rounded-full bg-brand-200 transition-[width] duration-700 ease-out" style={{ width: arrived ? `${(row.total / max) * 100}%` : '0%' }} />
            <span className="absolute inset-y-0 left-0 rounded-full bg-fg transition-[width] delay-150 duration-700 ease-out" style={{ width: arrived ? `${(row.inner / max) * 100}%` : '0%' }} />
          </div>
        </li>
      ))}
    </ul>
  );
}

/** Labelled vertical bars, one per stage; square-root scaled so a big first stage does not flatten the rest. */
export function StageBars({ stages }: { stages: ReadonlyArray<{ key: string; label: string; value: number }> }) {
  const peak = Math.sqrt(Math.max(1, ...stages.map((stage) => stage.value)));
  const arrived = useArrived(true, false);
  return (
    <div className="flex items-end gap-2">
      {stages.map((stage, index) => {
        const height = stage.value === 0 ? 6 : 14 + (Math.sqrt(stage.value) / peak) * 86;
        return (
          <div key={stage.key} className="group flex min-w-0 flex-1 flex-col items-center gap-1.5" title={`${stage.label}: ${stage.value}`}>
            <span className="tabular text-xs font-medium text-fg-muted transition-colors duration-fast group-hover:text-fg">{stage.value}</span>
            <div className="flex h-14 w-full items-end">
              <span
                className={cn('w-full rounded-md transition-[height] duration-700 ease-out', index === stages.length - 1 ? 'bg-fg' : 'bg-brand-200 group-hover:bg-brand-400')}
                style={{ height: arrived ? `${height}%` : '0%', transitionDelay: `${index * 60}ms` }}
              />
            </div>
            <span className="w-full truncate text-center text-xs text-fg-muted">{stage.label}</span>
          </div>
        );
      })}
    </div>
  );
}
