import { Badge, Card, CardHeader } from '@medro/design-system';
import { Link as RouterLink } from '@tanstack/react-router';
import { Bar, BarChart, CartesianGrid, ResponsiveContainer, Tooltip as ChartTooltip, XAxis, YAxis } from 'recharts';
import type { MessageKey } from '../../../shared/i18n/messages';
import { useT } from '../../../shared/i18n/useT';
import { compactMoney, money } from '../../deals/api';
import type { RepDashboard } from '../api';
import { ChartLegend, EmptyNote, StatTile, axisProps, barChartProps, barProps, chartCursor, glassTooltip, gridProps, palette } from './charts';

const ACTIVITY_LABEL: Record<string, MessageKey> = {
  call: 'dashboard.activity.call',
  meeting: 'dashboard.activity.meeting',
  demo: 'dashboard.activity.demo',
  email: 'dashboard.activity.email',
  note: 'dashboard.activity.note',
};

/** FR-09.1 Rep: what is due, my pipeline by stage, and activity against the meetings target. */
export function RepDashboardView({ data }: { data: RepDashboard }) {
  const t = useT();
  const activity = data.activityVsTarget;
  const pipelines = new Set(data.myPipeline.map((row) => row.pipeline));
  const chart = data.myPipeline.map((row) => ({
    stage: pipelines.size > 1 ? `${row.pipeline} · ${row.stage}` : row.stage,
    total: row.amountBase,
    weighted: row.weightedBase,
  }));
  const busiest = Math.max(1, ...activity.byType.map((row) => row.count));

  return (
    <div className="flex flex-col gap-4">
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <StatTile label={t('dashboard.rep.overdue')} value={String(data.tasks.overdue)} tone={data.tasks.overdue > 0 ? 'danger' : undefined} />
        <StatTile label={t('dashboard.rep.today')} value={String(data.tasks.dueToday)} />
        <StatTile label={t('dashboard.rep.week')} value={String(data.tasks.dueNext7Days)} />
        <StatTile
          label={t('dashboard.rep.meetings')}
          value={activity.attainmentPct === null ? String(activity.meetings) : `${activity.attainmentPct}%`}
          hint={
            activity.meetingTarget > 0
              ? t('dashboard.rep.meetingsHint', { meetings: activity.meetings, target: activity.meetingTarget, pct: activity.attainmentPct ?? 0 })
              : t('dashboard.rep.noTarget', { meetings: activity.meetings })
          }
        />
      </div>

      <div className="grid grid-cols-1 gap-4 xl:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]">
        <Card>
          <CardHeader
            title={t('dashboard.rep.dueTasks')}
            actions={
              <RouterLink to="/tasks" search={{}} className="text-sm font-medium text-fg-link hover:underline">
                {t('dashboard.rep.allTasks')}
              </RouterLink>
            }
          />
          {data.tasks.items.length === 0 ? (
            <EmptyNote>{t('dashboard.rep.noTasks')}</EmptyNote>
          ) : (
            <ul className="flex flex-col px-4 pb-4" aria-label={t('dashboard.rep.dueTasks')}>
              {data.tasks.items.map((task) => (
                <li key={task.id} className="flex items-center gap-3 border-b border-line py-2.5 last:border-b-0">
                  <span className="min-w-0 flex-1 truncate text-sm text-fg">{task.title}</span>
                  {task.overdue ? <Badge tone="danger">{t('dashboard.rep.overdueBadge')}</Badge> : null}
                  <span className="tabular text-xs text-fg-muted">{t.relative(task.dueAt)}</span>
                </li>
              ))}
            </ul>
          )}
        </Card>

        <Card>
          <CardHeader title={t('dashboard.rep.pipeline')} />
          {chart.length === 0 ? (
            <EmptyNote>{t('dashboard.rep.noPipeline')}</EmptyNote>
          ) : (
            <div className="h-72 px-2 pb-4">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={chart} margin={{ top: 8, right: 8, bottom: 8, left: 8 }} {...barChartProps}>
                  <CartesianGrid {...gridProps} />
                  <XAxis dataKey="stage" {...axisProps} interval={0} />
                  <YAxis {...axisProps} width={64} tickFormatter={(value: number) => compactMoney(value)} />
                  <ChartTooltip cursor={chartCursor} content={glassTooltip((value) => money(value))} />
                  
                  <Bar dataKey="total" name={t('dashboard.series.total')} fill={palette['1']} {...barProps} />
                  <Bar dataKey="weighted" name={t('dashboard.series.weighted')} fill={palette['2']} {...barProps} />
                </BarChart>
              </ResponsiveContainer>
              <ChartLegend
                items={[
                  { name: t('dashboard.series.total'), color: palette['1'] },
                  { name: t('dashboard.series.weighted'), color: palette['2'] },
                ]}
              />
            </div>
          )}
        </Card>
      </div>

      <Card>
        <CardHeader title={t('dashboard.rep.activity')} description={t('dashboard.rep.activityTotal', { count: activity.total })} />
        {activity.byType.length === 0 ? (
          <EmptyNote>{t('dashboard.rep.noActivity')}</EmptyNote>
        ) : (
          <ul className="flex flex-col gap-2 px-4 pb-4" aria-label={t('dashboard.rep.activity')}>
            {activity.byType.map((row) => (
              <li key={row.type} className="grid grid-cols-[8rem_minmax(0,1fr)_3rem] items-center gap-3 text-sm">
                <span className="text-fg">{ACTIVITY_LABEL[row.type] ? t(ACTIVITY_LABEL[row.type]!) : row.type}</span>
                <span className="h-2 overflow-hidden rounded-full bg-inset" aria-hidden>
                  <span className="block h-full rounded-full bg-info" style={{ width: `${(100 * row.count) / busiest}%` }} />
                </span>
                <span className="tabular text-right text-fg">{row.count}</span>
              </li>
            ))}
          </ul>
        )}
      </Card>
    </div>
  );
}
