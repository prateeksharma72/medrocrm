import { queryOptions } from '@tanstack/react-query';
import { api } from '../../shared/api/client';

/** Role dashboards (FR-09.1), the standard reports (FR-09.2) and their CSV export. */

export type DashboardRole = 'founder' | 'rep' | 'csm';
export type RangePreset = '30d' | '90d' | '365d';

export interface ReportFilters {
  readonly range?: RangePreset | undefined;
  readonly ownerId?: string | undefined;
  readonly pipelineId?: string | undefined;
  readonly businessLine?: 'services' | 'medroworks' | undefined;
}

const DAYS: Record<RangePreset, number> = { '30d': 29, '90d': 89, '365d': 364 };

/** The date window a preset stands for, ending today. */
export function rangeDates(range: RangePreset = '90d', today = new Date()): { from: string; to: string } {
  const to = today.toISOString().slice(0, 10);
  const start = new Date(today);
  start.setUTCDate(start.getUTCDate() - DAYS[range]);
  return { from: start.toISOString().slice(0, 10), to };
}

function filterQuery(filters: ReportFilters) {
  return {
    ...rangeDates(filters.range),
    ...(filters.ownerId ? { ownerId: filters.ownerId } : {}),
    ...(filters.pipelineId ? { pipelineId: filters.pipelineId } : {}),
    ...(filters.businessLine ? { businessLine: filters.businessLine } : {}),
  };
}

/** Which dashboard a role lands on. Anyone with report.read may open the others. */
export function defaultDashboard(roleKey: string): DashboardRole {
  if (roleKey === 'sales_rep') return 'rep';
  if (roleKey === 'customer_success') return 'csm';
  return 'founder';
}

export interface FounderDashboard {
  readonly role: 'founder';
  readonly dataAsOf: string | null;
  readonly pipelineByLine: Array<{ businessLine: string; deals: number; amountBase: number; weightedBase: number }>;
  readonly forecastVsQuota: {
    periodStart: string | null;
    periodEnd: string | null;
    quota: number;
    won: number;
    weightedOpen: number;
    forecast: number;
    attainmentPct: number | null;
    forecastPct: number | null;
  };
  readonly winRate: { won: number; lost: number; wonAmountBase: number; winRatePct: number | null };
  readonly topDeals: Array<{
    id: string;
    name: string;
    account: string;
    stage: string;
    ownerId: string | null;
    owner: string | null;
    amountBase: number | null;
    probability: number | null;
    expectedClose: string | null;
    businessLine: string;
  }>;
  readonly slaBreaches: {
    withSla: number;
    met: number;
    breached: number;
    pending: number;
    avgFirstTouchMinutes: number | null;
    compliancePct: number | null;
    recent: Array<{ id: string; name: string; ownerId: string | null; breachedAt: string }>;
  };
}

export interface RepDashboard {
  readonly role: 'rep';
  readonly dataAsOf: string | null;
  readonly userId: string;
  readonly tasks: {
    overdue: number;
    dueToday: number;
    dueNext7Days: number;
    items: Array<{ id: string; title: string; priority: string; dueAt: string; relatedType: string | null; relatedId: string | null; overdue: boolean }>;
  };
  readonly myPipeline: Array<{ pipeline: string; stage: string; position: number; deals: number; amountBase: number; weightedBase: number }>;
  readonly activityVsTarget: {
    byType: Array<{ type: string; count: number }>;
    total: number;
    meetings: number;
    meetingTarget: number;
    attainmentPct: number | null;
  };
}

export interface CsmDashboard {
  readonly role: 'csm';
  readonly dataAsOf: string | null;
  readonly trialFunnel: {
    stages: Array<{ key: string; stage: string; kind: string; deals: number; amountBase: number }>;
    paid: number;
    lost: number;
    trialToPaidPct: number | null;
  };
  readonly renewalsDue90d: {
    count: number;
    mrr: number;
    items: Array<{
      id: string;
      accountId: string;
      account: string;
      plan: string;
      mrr: number;
      currency: string;
      renewalDate: string;
      status: string;
      healthScore: number | null;
    }>;
  };
  readonly subscriptionHealth: Array<{ status: string; subscriptions: number; mrr: number; atRisk: number }>;
}

export type Dashboard = FounderDashboard | RepDashboard | CsmDashboard;

export const reportKeys = {
  dashboard: (role: DashboardRole, filters: ReportFilters) => ['dashboard', role, filters] as const,
  catalogue: ['reports', 'catalogue'] as const,
  report: (key: string, filters: ReportFilters) => ['reports', 'run', key, filters] as const,
  export: (id: string) => ['exports', id] as const,
};

export const dashboardQuery = <R extends DashboardRole>(role: R, filters: ReportFilters) =>
  queryOptions({
    queryKey: reportKeys.dashboard(role, filters),
    queryFn: async () =>
      (await api.get('/api/v1/dashboards/{role}', { path: { role }, query: filterQuery(filters) })) as Extract<Dashboard, { role: R }>,
    staleTime: 60_000,
  });

export const reportCatalogueQuery = queryOptions({
  queryKey: reportKeys.catalogue,
  queryFn: async () => (await api.get('/api/v1/reports')) as Array<{ key: string; title: string }>,
  staleTime: 10 * 60_000,
});

export interface ReportResult {
  readonly key: string;
  readonly title: string;
  readonly columns: string[];
  readonly rows: Array<Record<string, unknown>>;
}

export const reportQuery = (key: string, filters: ReportFilters) =>
  queryOptions({
    queryKey: reportKeys.report(key, filters),
    queryFn: async () => (await api.get('/api/v1/reports/{key}', { path: { key }, query: filterQuery(filters) })) as ReportResult,
    staleTime: 60_000,
  });

export interface ExportJob {
  readonly id: string;
  readonly status: 'queued' | 'running' | 'completed' | 'failed' | string;
  readonly rowCount: number | null;
  readonly capped: boolean | null;
  readonly downloadUrl: string | null;
  readonly error: string | null;
}

/** FR-12.3: a report export is a job — capped, watermarked and audited — so it is polled until it lands. */
export const exportQuery = (id: string) =>
  queryOptions({
    queryKey: reportKeys.export(id),
    queryFn: async () => (await api.get('/api/v1/exports/{id}', { path: { id } })) as ExportJob,
    refetchInterval: (query) => {
      const status = query.state.data?.status;
      return status === 'completed' || status === 'failed' ? false : 1500;
    },
  });

export async function requestReportExport(reportKey: string, filters: ReportFilters): Promise<{ exportId: string }> {
  const { from, to, ...rest } = filterQuery(filters);
  return (await api.post('/api/v1/exports', { body: { object: 'report', reportKey, filter: { from, to, ...rest } } })) as { exportId: string };
}

/** Columns that hold INR amounts, per report — `won` is a count in one report and money in another. */
const MONEY_COLUMNS = new Set(['amountBase', 'openPipeline', 'weighted', 'wonAmountBase', 'newMrr', 'expansionMrr', 'contractionMrr', 'churnedMrr', 'netNewMrr', 'endingMrr']);

export function columnKind(reportKey: string, column: string): 'money' | 'pct' | 'number' | 'text' {
  if (column.endsWith('Pct')) return 'pct';
  if (MONEY_COLUMNS.has(column) || (reportKey === 'pipeline-coverage' && (column === 'won' || column === 'quota'))) return 'money';
  return 'text';
}
