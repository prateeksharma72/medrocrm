import { Badge, StatusPill, Tooltip, cn } from '@medro/design-system';
import type { MessageKey } from '../../../shared/i18n/messages';
import { useT } from '../../../shared/i18n/useT';
import type { DealStatus, ForecastCategory, Stage } from '../api';

export const FORECAST_LABEL: Readonly<Record<ForecastCategory, MessageKey>> = {
  commit: 'deals.forecast.commit',
  best_case: 'deals.forecast.bestCase',
  pipeline: 'deals.forecast.pipeline',
  omitted: 'deals.forecast.omitted',
};

const FORECAST_DOT: Readonly<Record<ForecastCategory, string>> = {
  commit: 'bg-success',
  best_case: 'bg-info',
  pipeline: 'bg-line-strong',
  omitted: 'bg-warning',
};

/** FR-04.6: which bucket a deal sits in, as a dot the eye can scan down a column. */
export function ForecastDot({ category }: { category: ForecastCategory }) {
  const t = useT();
  return (
    <Tooltip content={t(FORECAST_LABEL[category])}>
      <span className="flex items-center">
        <span aria-hidden className={cn('size-2 rounded-full', FORECAST_DOT[category])} />
        <span className="sr-only">{t(FORECAST_LABEL[category])}</span>
      </span>
    </Tooltip>
  );
}

/** FR-04.4: a deal nobody has touched inside its stage's stagnation window. */
export function StaleBadge({ days }: { days?: number }) {
  const t = useT();
  return <Badge tone="warning">{days === undefined ? t('deals.stale.badge') : t('deals.stale.days', { days })}</Badge>;
}

export function DealStatusPill({ status }: { status: DealStatus }) {
  const t = useT();
  const label: Record<DealStatus, MessageKey> = { open: 'deals.status.open', won: 'deals.status.won', lost: 'deals.status.lost' };
  return <StatusPill kind="deal" value={status} label={t(label[status])} />;
}

/**
 * The stage stepper on a deal record: where the deal is, what came before, and
 * what is next. Each step is a button, so the whole pipeline is reachable
 * without a drag.
 */
export function StageStepper({
  stages,
  currentStageId,
  onPick,
  disabled,
}: {
  stages: readonly Stage[];
  currentStageId: string;
  onPick: (stage: Stage) => void;
  disabled?: boolean;
}) {
  const t = useT();
  const currentIndex = stages.findIndex((stage) => stage.id === currentStageId);

  return (
    <ol className="flex flex-wrap items-center gap-1" aria-label={t('deals.stages')}>
      {stages.map((stage, index) => {
        const done = index < currentIndex;
        const current = index === currentIndex;
        return (
          <li key={stage.id}>
            <button
              type="button"
              disabled={disabled || current}
              aria-current={current ? 'step' : undefined}
              onClick={() => onPick(stage)}
              className={cn(
                'h-7 rounded-md px-2.5 text-sm font-medium transition-colors duration-fast',
                current
                  ? 'bg-action text-action-on'
                  : done
                    ? 'bg-selected text-fg-link hover:bg-hover'
                    : 'text-fg-secondary hover:bg-hover hover:text-fg',
                disabled && !current && 'cursor-not-allowed opacity-60 hover:bg-transparent',
              )}
            >
              {stage.name}
            </button>
          </li>
        );
      })}
    </ol>
  );
}
