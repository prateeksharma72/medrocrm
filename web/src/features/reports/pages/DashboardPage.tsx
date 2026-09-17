import { ErrorState, Segmented, Select, Skeleton } from '@medro/design-system';
import { useQuery } from '@tanstack/react-query';
import { getRouteApi } from '@tanstack/react-router';
import { describeError } from '../../../shared/api/client';
import { useCan, useMe } from '../../../shared/auth/me';
import type { MessageKey } from '../../../shared/i18n/messages';
import { useT } from '../../../shared/i18n/useT';
import { dashboardQuery, defaultDashboard, type DashboardRole, type RangePreset } from '../api';
import { CsmDashboardView } from '../components/CsmDashboardView';
import { FounderDashboardView } from '../components/FounderDashboardView';
import { RepDashboardView } from '../components/RepDashboardView';

const route = getRouteApi('/app/');

const ROLE_LABEL: Record<DashboardRole, MessageKey> = {
  founder: 'dashboard.role.founder',
  rep: 'dashboard.role.rep',
  csm: 'dashboard.role.csm',
};

const RANGES: ReadonlyArray<[RangePreset, MessageKey]> = [
  ['30d', 'dashboard.range.30d'],
  ['90d', 'dashboard.range.90d'],
  ['365d', 'dashboard.range.365d'],
];

/**
 * Home is the role dashboard (FR-09.1). A rep lands on their own work, customer
 * success on renewals, everyone else on the company view; people who manage
 * others can switch between the three. The role and range live in the URL.
 */
export function DashboardPage() {
  const t = useT();
  const me = useMe();
  const can = useCan();
  const search = route.useSearch();
  const navigate = route.useNavigate();

  const home = defaultDashboard(me.user.roleKey);
  const canSwitch = home === 'founder';
  const role = canSwitch ? (search.dashboard ?? home) : home;
  const range = search.range ?? '90d';
  const allowed = can('report.read');
  const dashboard = useQuery({ ...dashboardQuery(role, { range }), enabled: allowed });

  const setSearch = (patch: Partial<typeof search>) => void navigate({ search: (previous) => ({ ...previous, ...patch }), replace: true });

  const hour = new Date().getHours();
  const greeting = hour < 12 ? 'home.greeting.morning' : hour < 17 ? 'home.greeting.afternoon' : 'home.greeting.evening';
  const firstName = me.user.fullName.split(' ')[0] ?? me.user.fullName;

  return (
    <div className="flex flex-col gap-4 px-6 pb-6 pt-4">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-3xl font-semibold tracking-tight text-fg">{t(greeting, { name: firstName })}</h1>
          <p className="mt-1 text-sm text-fg-muted">
            {dashboard.data?.dataAsOf ? t('dashboard.asOf', { time: t.relative(dashboard.data.dataAsOf) }) : t('home.subtitle')}
          </p>
        </div>

        {allowed ? (
          <div className="flex flex-wrap items-center gap-2">
            {canSwitch ? (
              <Segmented
                label={t('dashboard.view')}
                value={role}
                onChange={(key) => setSearch({ dashboard: key === home ? undefined : key })}
                options={(Object.keys(ROLE_LABEL) as DashboardRole[]).map((key) => ({ value: key, label: t(ROLE_LABEL[key]) }))}
              />
            ) : null}
            <div className="w-40">
              <Select
                value={range}
                onValueChange={(value) => setSearch({ range: value === '90d' ? undefined : (value as RangePreset) })}
                aria-label={t('dashboard.range')}
                options={RANGES.map(([value, label]) => ({ value, label: t(label) }))}
              />
            </div>
          </div>
        ) : null}
      </div>

      {!allowed ? null : dashboard.isPending ? (
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4" aria-busy>
          {[0, 1, 2, 3].map((index) => (
            <Skeleton key={index} className="h-24" />
          ))}
          <Skeleton className="h-72 sm:col-span-2 xl:col-span-4" />
        </div>
      ) : dashboard.isError ? (
        <ErrorState title={describeError(dashboard.error).title} onRetry={() => void dashboard.refetch()} />
      ) : dashboard.data.role === 'founder' ? (
        <FounderDashboardView data={dashboard.data} />
      ) : dashboard.data.role === 'rep' ? (
        <RepDashboardView data={dashboard.data} />
      ) : (
        <CsmDashboardView data={dashboard.data} />
      )}
    </div>
  );
}
