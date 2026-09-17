import { Card, CardHeader, EmptyState, Select, Skeleton, cn } from '@medro/design-system';
import { useQuery } from '@tanstack/react-query';
import { getRouteApi } from '@tanstack/react-router';
import { TrendingUp } from 'lucide-react';
import { useMemo } from 'react';
import { Area, AreaChart, CartesianGrid, ResponsiveContainer, Tooltip as ChartTooltip, XAxis, YAxis } from 'recharts';
import { useT } from '../../../shared/i18n/useT';
import { directoryQuery } from '../../leads/api';
import { attainmentQuery, compactMoney, forecastQuery, money, pipelinesWithStagesQuery } from '../api';
import { ChartGradients, ChartLegend, areaProps, axisProps, chartCursor, glassTooltip, gridProps, palette } from '../../reports/components/charts';

const route = getRouteApi('/app/forecast');

/**
 * FR-04.6 weighted forecast and FR-09.5 quota attainment.
 *
 * Commit and best case are stacked because they add up to the number a manager
 * is asked for; the weighted line is shown beside them rather than on top, so
 * the two readings are never confused.
 */
export function ForecastPage() {
  const t = useT();
  const search = route.useSearch();
  const navigate = route.useNavigate();
  const granularity = search.granularity ?? 'month';
  const groupByOwner = search.groupBy === 'owner';

  const pipelines = useQuery(pipelinesWithStagesQuery);
  const people = useQuery(directoryQuery);
  const forecast = useQuery(
    forecastQuery({
      granularity,
      ...(search.pipeline ? { pipelineId: pipelines.data?.find((pipeline) => pipeline.key === search.pipeline)?.id } : {}),
      groupByOwner,
    }),
  );
  const attainment = useQuery(attainmentQuery);

  const setSearch = (patch: Partial<typeof search>) => void navigate({ search: (previous) => ({ ...previous, ...patch }), replace: true });

  const chartData = useMemo(() => {
    const byPeriod = new Map<string, { period: string; commit: number; bestCase: number; pipeline: number; weighted: number }>();
    for (const bucket of forecast.data ?? []) {
      const current = byPeriod.get(bucket.period) ?? { period: bucket.period, commit: 0, bestCase: 0, pipeline: 0, weighted: 0 };
      current.commit += Number(bucket.commitBase);
      current.bestCase += Number(bucket.bestCaseBase);
      current.pipeline += Number(bucket.pipelineBase);
      current.weighted += Number(bucket.weightedBase);
      byPeriod.set(bucket.period, current);
    }
    return [...byPeriod.values()].sort((a, b) => a.period.localeCompare(b.period));
  }, [forecast.data]);

  const byOwner = useMemo(() => {
    if (!groupByOwner) return [];
    const totals = new Map<string, { ownerId: string; commit: number; weighted: number; total: number }>();
    for (const bucket of forecast.data ?? []) {
      const key = bucket.ownerId ?? 'unassigned';
      const current = totals.get(key) ?? { ownerId: key, commit: 0, weighted: 0, total: 0 };
      current.commit += Number(bucket.commitBase);
      current.weighted += Number(bucket.weightedBase);
      current.total += Number(bucket.totalBase);
      totals.set(key, current);
    }
    return [...totals.values()].sort((a, b) => b.weighted - a.weighted);
  }, [forecast.data, groupByOwner]);


  return (
    <div className="flex flex-col gap-4 px-6 pb-6 pt-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-3xl font-semibold tracking-tight text-fg">{t('forecast.title')}</h1>
        <div className="flex items-center gap-2">
          <div className="w-44">
            <Select
              value={search.pipeline ?? 'all'}
              onValueChange={(value) => setSearch({ pipeline: value === 'all' ? undefined : value })}
              aria-label={t('forecast.pipeline')}
              options={[{ value: 'all', label: t('forecast.allPipelines') }, ...(pipelines.data ?? []).map((pipeline) => ({ value: pipeline.key, label: pipeline.name }))]}
            />
          </div>
          <div className="w-36">
            <Select
              value={granularity}
              onValueChange={(value) => setSearch({ granularity: value as 'month' | 'quarter' })}
              aria-label={t('forecast.granularity')}
              options={[
                { value: 'month', label: t('forecast.month') },
                { value: 'quarter', label: t('forecast.quarter') },
              ]}
            />
          </div>
          <button
            type="button"
            aria-pressed={groupByOwner}
            onClick={() => setSearch({ groupBy: groupByOwner ? undefined : 'owner' })}
            className={cn(
              'h-control rounded-full px-4 text-sm font-medium transition-colors duration-fast',
              groupByOwner ? 'bg-selected text-fg-link shadow-sm' : 'card text-fg-secondary hover:text-fg',
            )}
          >
            {t('forecast.byOwner')}
          </button>
        </div>
      </div>

      <Card>
        <CardHeader title={t('forecast.weighted')} description={t('forecast.weightedHelp')} />
        <div className="h-80 px-2 pb-4">
          {forecast.isPending ? (
            <Skeleton className="h-full" />
          ) : chartData.length === 0 ? (
            <EmptyState icon={TrendingUp} title={t('forecast.empty')} description={t('forecast.emptyBody')} />
          ) : (
            <ResponsiveContainer width="100%" height="100%">
              <AreaChart data={chartData} margin={{ top: 8, right: 8, bottom: 8, left: 8 }}>
                <ChartGradients />
                <CartesianGrid {...gridProps} />
                <XAxis
                  dataKey="period"
                  {...axisProps}
                  tickFormatter={(value: string) => t.date(`${value}T00:00:00`, { month: 'short', year: '2-digit' })}
                />
                <YAxis {...axisProps} width={64} tickFormatter={(value: number) => compactMoney(value)} />
                <ChartTooltip cursor={chartCursor} content={glassTooltip((value) => money(value))} />

                <Area dataKey="commit" stackId="forecast" name={t('deals.forecast.commit')} {...areaProps('1')} />
                <Area dataKey="bestCase" stackId="forecast" name={t('deals.forecast.bestCase')} {...areaProps('2')} />
                <Area dataKey="pipeline" stackId="forecast" name={t('deals.forecast.pipeline')} {...areaProps('3')} />
                <Area dataKey="weighted" name={t('forecast.weightedSeries')} {...areaProps('4')} />
              </AreaChart>
            </ResponsiveContainer>
          )}
          {chartData.length > 0 ? (
            <ChartLegend
              items={[
                { name: t('deals.forecast.commit'), color: palette['1'] },
                { name: t('deals.forecast.bestCase'), color: palette['2'] },
                { name: t('deals.forecast.pipeline'), color: palette['3'] },
                { name: t('forecast.weightedSeries'), color: palette['4'] },
              ]}
            />
          ) : null}
        </div>
      </Card>

      {groupByOwner ? (
        <Card>
          <CardHeader title={t('forecast.byOwnerTitle')} />
          <ul className="flex flex-col px-4 pb-4" aria-label={t('forecast.byOwnerTitle')}>
            {byOwner.map((entry) => (
              <li key={entry.ownerId} className="flex items-center gap-3 border-b border-line py-2.5 last:border-b-0">
                <span className="min-w-0 flex-1 truncate text-sm text-fg">
                  {entry.ownerId === 'unassigned' ? t('leads.unassigned') : (people.data?.find((person) => person.id === entry.ownerId)?.fullName ?? entry.ownerId)}
                </span>
                <span className="tabular w-32 text-right text-sm text-fg-muted">{money(entry.total)}</span>
                <span className="tabular w-32 text-right text-sm font-medium text-fg">{money(entry.weighted)}</span>
              </li>
            ))}
          </ul>
        </Card>
      ) : null}

      <Card>
        <CardHeader title={t('forecast.quota')} description={t('forecast.quotaHelp')} />
        <div className="px-4 pb-4">
          {attainment.isPending ? (
            <Skeleton className="h-24" />
          ) : (attainment.data ?? []).length === 0 ? (
            <p className="text-sm text-fg-muted">{t('forecast.noQuota')}</p>
          ) : (
            <ul className="flex flex-col gap-3" aria-label={t('forecast.quota')}>
              {attainment.data!.map((entry) => {
                const pct = Math.max(0, Math.min(150, entry.attainmentPct));
                const holder = entry.holder.userId
                  ? (people.data?.find((person) => person.id === entry.holder.userId)?.fullName ?? entry.holder.userId)
                  : t('forecast.team');
                return (
                  <li key={`${entry.holder.userId ?? entry.holder.teamId}-${entry.periodStart}`}>
                    <div className="flex items-baseline justify-between gap-2 text-sm">
                      <span className="truncate text-fg">{holder}</span>
                      <span className="tabular text-fg-muted">
                        {t('forecast.attainment', { closed: compactMoney(entry.closedWonBase), target: compactMoney(entry.targetBase), pct: Math.round(entry.attainmentPct) })}
                      </span>
                    </div>
                    <div className="mt-1 h-2 overflow-hidden rounded-full bg-inset" role="img" aria-label={t('forecast.attainmentAria', { holder, pct: Math.round(entry.attainmentPct) })}>
                      <div className={cn('h-full rounded-full', pct >= 100 ? 'bg-success' : pct >= 60 ? 'bg-info' : 'bg-warning')} style={{ width: `${Math.min(100, pct)}%` }} />
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      </Card>
    </div>
  );
}
