import { Card, cn, tokens } from '@medro/design-system';

/** Shared chart styling, so every dashboard chart reads from the same tokens. */
export const axisTick = { fontSize: 12, fill: tokens.color.chart.axis };
export const gridStroke = tokens.color.chart.grid;
export const palette = tokens.color.chart.categorical;
export const tooltipStyle = {
  borderRadius: 8,
  borderWidth: 1,
  borderStyle: 'solid',
  borderColor: tokens.color.border.default,
  fontSize: 12,
} as const;
export const hoverFill = tokens.color.bg.hover;

/** One headline figure. A labelled region, so a screen reader hears the label before the number. */
export function StatTile({ label, value, hint, tone }: { label: string; value: string; hint?: string; tone?: 'danger' | undefined }) {
  return (
    <section aria-label={label}>
      <Card className="flex h-full flex-col gap-1 p-4">
        <p className="text-sm text-fg-muted">{label}</p>
        <p className={cn('tabular text-2xl font-semibold', tone === 'danger' ? 'text-danger-fg' : 'text-fg')}>{value}</p>
        {hint ? <p className="text-xs text-fg-muted">{hint}</p> : null}
      </Card>
    </section>
  );
}

export function EmptyNote({ children }: { children: string }) {
  return <p className="px-4 pb-4 text-sm text-fg-muted">{children}</p>;
}
