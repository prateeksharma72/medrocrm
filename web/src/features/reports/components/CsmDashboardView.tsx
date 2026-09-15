import { Card, CardHeader } from '@medro/design-system';
import { Link as RouterLink } from '@tanstack/react-router';
import { Bar, BarChart, CartesianGrid, ResponsiveContainer, Tooltip as ChartTooltip, XAxis, YAxis } from 'recharts';
import { useT } from '../../../shared/i18n/useT';
import { compactMoney, money } from '../../deals/api';
import type { CsmDashboard } from '../api';
import { EmptyNote, StatTile, axisTick, gridStroke, hoverFill, palette, tooltipStyle } from './charts';

/** FR-09.1 CSM: the MedroWorks trial funnel, renewals due in 90 days and subscription health. */
export function CsmDashboardView({ data }: { data: CsmDashboard }) {
  const t = useT();
  const funnel = data.trialFunnel;
  const atRisk = data.subscriptionHealth.reduce((sum, row) => sum + row.atRisk, 0);
  const activeMrr = data.subscriptionHealth.filter((row) => row.status === 'active').reduce((sum, row) => sum + row.mrr, 0);

  return (
    <div className="flex flex-col gap-4">
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <StatTile
          label={t('dashboard.csm.renewals')}
          value={String(data.renewalsDue90d.count)}
          hint={t('dashboard.csm.renewalsHint', { mrr: compactMoney(data.renewalsDue90d.mrr) })}
        />
        <StatTile label={t('dashboard.csm.activeMrr')} value={compactMoney(activeMrr)} />
        <StatTile
          label={t('dashboard.csm.trialToPaid')}
          value={funnel.trialToPaidPct === null ? t('dashboard.none') : `${funnel.trialToPaidPct}%`}
          hint={t('dashboard.csm.trialHint', { paid: funnel.paid, lost: funnel.lost })}
        />
        <StatTile label={t('dashboard.csm.atRisk')} value={String(atRisk)} hint={t('dashboard.csm.atRiskHint')} tone={atRisk > 0 ? 'danger' : undefined} />
      </div>

      <div className="grid grid-cols-1 gap-4 xl:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
        <Card>
          <CardHeader title={t('dashboard.csm.funnel')} description={t('dashboard.csm.funnelHelp')} />
          {funnel.stages.length === 0 ? (
            <EmptyNote>{t('dashboard.csm.noFunnel')}</EmptyNote>
          ) : (
            <div className="h-72 px-2 pb-4">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={funnel.stages} margin={{ top: 8, right: 8, bottom: 8, left: 8 }}>
                  <CartesianGrid stroke={gridStroke} vertical={false} />
                  <XAxis dataKey="stage" tickLine={false} axisLine={false} tick={axisTick} interval={0} />
                  <YAxis tickLine={false} axisLine={false} width={40} tick={axisTick} allowDecimals={false} />
                  <ChartTooltip cursor={{ fill: hoverFill }} contentStyle={tooltipStyle} />
                  <Bar dataKey="deals" name={t('dashboard.series.deals')} fill={palette['1']} radius={[4, 4, 0, 0]} />
                </BarChart>
              </ResponsiveContainer>
            </div>
          )}
        </Card>

        <Card>
          <CardHeader title={t('dashboard.csm.health')} />
          {data.subscriptionHealth.length === 0 ? (
            <EmptyNote>{t('dashboard.csm.noRenewals')}</EmptyNote>
          ) : (
            <ul className="flex flex-col px-4 pb-4" aria-label={t('dashboard.csm.health')}>
              {data.subscriptionHealth.map((row) => (
                <li key={row.status} className="flex items-center gap-3 border-b border-line py-2.5 last:border-b-0">
                  <span className="min-w-0 flex-1 truncate text-sm capitalize text-fg">{row.status.replace(/_/g, ' ')}</span>
                  <span className="tabular text-xs text-fg-muted">
                    {t('dashboard.csm.healthRow', { count: row.subscriptions, mrr: compactMoney(row.mrr) })}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </Card>
      </div>

      <Card>
        <CardHeader title={t('dashboard.csm.renewalList')} />
        {data.renewalsDue90d.items.length === 0 ? (
          <EmptyNote>{t('dashboard.csm.noRenewals')}</EmptyNote>
        ) : (
          <ul className="flex flex-col px-4 pb-4" aria-label={t('dashboard.csm.renewalList')}>
            {data.renewalsDue90d.items.map((renewal) => (
              <li key={renewal.id} className="flex flex-wrap items-center gap-3 border-b border-line py-2.5 last:border-b-0">
                <div className="min-w-0 flex-1">
                  <RouterLink to="/accounts/$accountId" params={{ accountId: renewal.accountId }} className="block truncate text-sm font-medium text-fg hover:text-fg-link hover:underline">
                    {renewal.account}
                  </RouterLink>
                  <p className="truncate text-xs text-fg-muted">
                    {renewal.plan}
                    {renewal.healthScore === null ? '' : ` · ${t('dashboard.health', { score: renewal.healthScore })}`}
                  </p>
                </div>
                <span className="tabular text-xs text-fg-muted">{t.date(renewal.renewalDate, { dateStyle: 'medium' })}</span>
                <span className="tabular w-28 text-right text-sm text-fg">{money(renewal.mrr, renewal.currency)}</span>
              </li>
            ))}
          </ul>
        )}
      </Card>
    </div>
  );
}
