import { Card, cn, tokens } from '@medro/design-system';
import type { ReactNode } from 'react';

/**
 * Shared chart furniture, so every chart in the app reads as one system: the
 * same palette, the same dashed horizontal grid, the same glass tooltip, and a
 * guide line instead of the library's grey hover block.
 */
export const palette = tokens.color.chart.categorical;
export const axisTick = { fontSize: 12, fill: tokens.color.chart.axis } as const;

/** Horizontal, dashed, hairline. No vertical lines and no axis rules. */
export const gridProps = {
  stroke: tokens.color.chart.grid,
  strokeDasharray: '4 4',
  vertical: false,
} as const;

export const axisProps = { tickLine: false, axisLine: false, tick: axisTick } as const;

/** Bars: capped width, rounded top, generous gaps. */
export const barProps = { maxBarSize: 40, radius: [8, 8, 8, 8] as [number, number, number, number] } as const;
export const barChartProps = { barGap: 6, barCategoryGap: '30%' } as const;

/** A 1px vertical guide rather than a full-height grey rectangle. */
export const chartCursor = { fill: tokens.color.bg.subtle, stroke: 'none', radius: 12 } as const;

/** Stacked segments are separated by a hairline in the surface colour. */
export const stackedBarProps = { maxBarSize: 48, stroke: tokens.color.bg.surface, strokeWidth: 2 } as const;

export interface TooltipRow {
  readonly name: string;
  readonly value: string;
  readonly color: string;
}

/** The tooltip every chart uses: glass, a colour dot per series, tabular values. */
export function ChartTooltipCard({ title, rows }: { title: ReactNode; rows: readonly TooltipRow[] }) {
  return (
    <div className="floating min-w-44 p-3">
      <p className="mb-1.5 text-sm font-semibold text-fg">{title}</p>
      <ul className="flex flex-col gap-1">
        {rows.map((row) => (
          <li key={row.name} className="flex items-center gap-2 text-xs">
            <span aria-hidden className="size-2 shrink-0 rounded-full" style={{ backgroundColor: row.color }} />
            <span className="min-w-0 flex-1 truncate text-fg-secondary">{row.name}</span>
            <span className="tabular font-medium text-fg">{row.value}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

/**
 * Recharts hands the tooltip a loosely typed payload; this narrows it once so
 * each chart only supplies a value formatter.
 */
interface RechartsTooltipPayload {
  readonly active?: boolean;
  readonly label?: string | number;
  readonly payload?: ReadonlyArray<{ name?: string; value?: number | string; color?: string; fill?: string }>;
}

export function glassTooltip(format: (value: number) => string) {
  return function GlassTooltip({ active, label, payload }: RechartsTooltipPayload) {
    if (!active || !payload || payload.length === 0) return null;
    return (
      <ChartTooltipCard
        title={String(label ?? '')}
        rows={payload.map((entry) => ({
          name: entry.name ?? '',
          value: format(Number(entry.value ?? 0)),
          color: entry.color ?? entry.fill ?? palette['1'],
        }))}
      />
    );
  };
}

/** Legend chips: a dot and a label, centred under the chart. */
export function ChartLegend({ items }: { items: ReadonlyArray<{ name: string; color: string }> }) {
  return (
    <ul className="flex flex-wrap items-center justify-center gap-2 pt-2">
      {items.map((item) => (
        <li key={item.name} className="surface-flat flex items-center gap-1.5 rounded-full px-2.5 py-1 text-xs text-fg-secondary">
          <span aria-hidden className="size-2 rounded-full" style={{ backgroundColor: item.color }} />
          {item.name}
        </li>
      ))}
    </ul>
  );
}

/** One headline figure. A labelled region, so a screen reader hears the label before the number. */
export function StatTile({ label, value, hint, tone, visual }: { label: string; value: string; hint?: string; tone?: 'danger' | undefined; visual?: ReactNode }) {
  return (
    <section aria-label={label}>
      <Card className="flex h-full flex-col gap-1 p-5 transition-shadow duration-base hover:shadow-md">
        <p className="text-sm text-fg-secondary">{label}</p>
        <p className={cn('tabular mt-1 text-3xl font-semibold tracking-tight', tone === 'danger' ? 'text-danger-fg' : 'text-fg')}>{value}</p>
        {hint ? <p className="text-sm text-fg-muted">{hint}</p> : null}
        {visual ? <div className="mt-auto pt-5">{visual}</div> : null}
      </Card>
    </section>
  );
}

export function EmptyNote({ children }: { children: string }) {
  return <p className="px-6 pb-6 text-sm text-fg-muted">{children}</p>;
}

/**
 * Area series: a smooth curve with a soft gradient under it and no dots — the
 * shape of the trend is the point, and a dot per category adds noise, not
 * information. The hovered point still gets a marker.
 */
export const AREA_KEYS = ['1', '2', '3', '4'] as const;

export function ChartGradients() {
  return (
    <defs>
      {AREA_KEYS.map((key) => (
        <linearGradient key={key} id={`area-${key}`} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor={palette[key]} stopOpacity={0.35} />
          <stop offset="100%" stopColor={palette[key]} stopOpacity={0.02} />
        </linearGradient>
      ))}
    </defs>
  );
}

export function areaProps(key: (typeof AREA_KEYS)[number]) {
  return {
    type: 'monotone' as const,
    stroke: palette[key],
    strokeWidth: 2.5,
    fill: `url(#area-${key})`,
    dot: false as const,
    activeDot: { r: 4, strokeWidth: 2 },
  };
}
