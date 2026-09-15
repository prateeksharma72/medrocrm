import { Card, CardHeader } from '@medro/design-system';
import { Link as RouterLink } from '@tanstack/react-router';
import { Bar, BarChart, CartesianGrid, Legend, ResponsiveContainer, Tooltip as ChartTooltip, XAxis, YAxis } from 'recharts';
import { useT } from '../../../shared/i18n/useT';
import { compactMoney, money } from '../../deals/api';
import type { FounderDashboard } from '../api';
import { EmptyNote, StatTile, axisTick, gridStroke, hoverFill, palette, tooltipStyle } from './charts';

/** FR-09.1 Founder: forecast against quota, pipeline by line, win rate, top deals and SLA breaches. */
export function FounderDashboardView({ data }: { data: FounderDashboard }) {
  const t = useT();
  const forecast = data.forecastVsQuota;
  const pct = (value: number | null) => (value === null ? t('dashboard.none') : `${value}%`);
  const lineLabel = (line: string) =>
    line === 'services' ? t('dashboard.line.services') : line === 'medroworks' ? t('dashboard.line.medroworks') : t('dashboard.line.both');
  const chart = data.pipelineByLine.map((row) => ({ line: lineLabel(row.businessLine), total: row.amountBase, weighted: row.weightedBase }));

  return (
    <div className="flex flex-col gap-4">
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <StatTile
          label={t('dashboard.founder.forecast')}
          value={compactMoney(forecast.forecast)}
          hint={forecast.forecastPct === null ? t('dashboard.founder.noQuota') : t('dashboard.founder.forecastHint', { pct: forecast.forecastPct, quota: compactMoney(forecast.quota) })}
        />
        <StatTile
          label={t('dashboard.founder.won')}
          value={compactMoney(data.winRate.wonAmountBase)}
          hint={t('dashboard.founder.wonHint', { won: data.winRate.won, lost: data.winRate.lost })}
        />
        <StatTile label={t('dashboard.founder.winRate')} value={pct(data.winRate.winRatePct)} hint={t('dashboard.founder.winRateHint')} />
        <StatTile
          label={t('dashboard.founder.sla')}
          value={pct(data.slaBreaches.compliancePct)}
          hint={t('dashboard.founder.slaHint', { breached: data.slaBreaches.breached, pending: data.slaBreaches.pending })}
          tone={data.slaBreaches.breached > 0 ? 'danger' : undefined}
        />
      </div>

      <div className="grid grid-cols-1 gap-4 xl:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
        <Card>
          <CardHeader title={t('dashboard.founder.byLine')} description={t('dashboard.founder.byLineHelp')} />
          {chart.length === 0 ? (
            <EmptyNote>{t('dashboard.founder.noDeals')}</EmptyNote>
          ) : (
            <div className="h-72 px-2 pb-4">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={chart} margin={{ top: 8, right: 8, bottom: 8, left: 8 }}>
                  <CartesianGrid stroke={gridStroke} vertical={false} />
                  <XAxis dataKey="line" tickLine={false} axisLine={false} tick={axisTick} />
                  <YAxis tickLine={false} axisLine={false} width={64} tick={axisTick} tickFormatter={(value: number) => compactMoney(value)} />
                  <ChartTooltip cursor={{ fill: hoverFill }} contentStyle={tooltipStyle} formatter={(value: number, name: string) => [money(value), name]} />
                  <Legend wrapperStyle={{ fontSize: 12 }} />
                  <Bar dataKey="total" name={t('dashboard.series.total')} fill={palette['1']} radius={[4, 4, 0, 0]} />
                  <Bar dataKey="weighted" name={t('dashboard.series.weighted')} fill={palette['2']} radius={[4, 4, 0, 0]} />
                </BarChart>
              </ResponsiveContainer>
            </div>
          )}
        </Card>

        <Card>
          <CardHeader title={t('dashboard.founder.breaches')} />
          {data.slaBreaches.recent.length === 0 ? (
            <EmptyNote>{t('dashboard.founder.noBreaches')}</EmptyNote>
          ) : (
            <ul className="flex flex-col px-4 pb-4" aria-label={t('dashboard.founder.breaches')}>
              {data.slaBreaches.recent.map((lead) => (
                <li key={lead.id} className="flex items-center gap-3 border-b border-line py-2.5 last:border-b-0">
                  <RouterLink to="/leads/$leadId" params={{ leadId: lead.id }} className="min-w-0 flex-1 truncate text-sm font-medium text-fg hover:text-fg-link hover:underline">
                    {lead.name}
                  </RouterLink>
                  <span className="text-xs text-fg-muted">{t('dashboard.founder.breachedAt', { time: t.relative(lead.breachedAt) })}</span>
                </li>
              ))}
            </ul>
          )}
        </Card>
      </div>

      <Card>
        <CardHeader title={t('dashboard.founder.topDeals')} />
        {data.topDeals.length === 0 ? (
          <EmptyNote>{t('dashboard.founder.noDeals')}</EmptyNote>
        ) : (
          <ul className="flex flex-col px-4 pb-4" aria-label={t('dashboard.founder.topDeals')}>
            {data.topDeals.map((deal) => (
              <li key={deal.id} className="flex items-center gap-3 border-b border-line py-2.5 last:border-b-0">
                <div className="min-w-0 flex-1">
                  <RouterLink to="/deals/$dealId" params={{ dealId: deal.id }} className="block truncate text-sm font-medium text-fg hover:text-fg-link hover:underline">
                    {deal.name}
                  </RouterLink>
                  <p className="truncate text-xs text-fg-muted">
                    {[deal.account, deal.stage, deal.owner].filter(Boolean).join(' · ')}
                  </p>
                </div>
                <span className="tabular text-sm text-fg">{deal.amountBase === null ? t('dashboard.none') : money(deal.amountBase)}</span>
              </li>
            ))}
          </ul>
        )}
      </Card>
    </div>
  );
}
