import { Button, Card, CardHeader, DataTable, EmptyState, ErrorState, Select, cn, type ColumnDef } from '@medro/design-system';
import { useMutation, useQuery } from '@tanstack/react-query';
import { getRouteApi } from '@tanstack/react-router';
import { BarChart3, Download, FileDown } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { describeError } from '../../../shared/api/client';
import type { MessageKey } from '../../../shared/i18n/messages';
import { useT } from '../../../shared/i18n/useT';
import { money } from '../../deals/api';
import { columnKind, exportQuery, reportCatalogueQuery, reportQuery, requestReportExport, type RangePreset } from '../api';

const route = getRouteApi('/app/reports');

type Row = Record<string, unknown> & { __row: string };

const RANGES: ReadonlyArray<[RangePreset, MessageKey]> = [
  ['30d', 'dashboard.range.30d'],
  ['90d', 'dashboard.range.90d'],
  ['365d', 'dashboard.range.365d'],
];

const COLUMN_LABEL: Record<string, MessageKey> = {
  source: 'reports.col.source',
  subSource: 'reports.col.subSource',
  businessLine: 'reports.col.businessLine',
  created: 'reports.col.created',
  contacted: 'reports.col.contacted',
  qualified: 'reports.col.qualified',
  converted: 'reports.col.converted',
  conversionPct: 'reports.col.conversionPct',
  pipeline: 'reports.col.pipeline',
  stage: 'reports.col.stage',
  entered: 'reports.col.entered',
  advanced: 'reports.col.advanced',
  lost: 'reports.col.lost',
  avgDaysInStage: 'reports.col.avgDaysInStage',
  outcome: 'reports.col.outcome',
  lossReason: 'reports.col.lossReason',
  competitor: 'reports.col.competitor',
  deals: 'reports.col.deals',
  amountBase: 'reports.col.amountBase',
  avgCycleDays: 'reports.col.avgCycleDays',
  rep: 'reports.col.rep',
  calls: 'reports.col.calls',
  meetings: 'reports.col.meetings',
  demos: 'reports.col.demos',
  emails: 'reports.col.emails',
  notes: 'reports.col.notes',
  total: 'reports.col.total',
  talkHours: 'reports.col.talkHours',
  owner: 'reports.col.owner',
  withSla: 'reports.col.withSla',
  met: 'reports.col.met',
  breached: 'reports.col.breached',
  pending: 'reports.col.pending',
  compliancePct: 'reports.col.compliancePct',
  avgFirstTouchMinutes: 'reports.col.avgFirstTouchMinutes',
  openPipeline: 'reports.col.openPipeline',
  weighted: 'reports.col.weighted',
  won: 'reports.col.won',
  quota: 'reports.col.quota',
  coverageRatio: 'reports.col.coverageRatio',
  month: 'reports.col.month',
  paid: 'reports.col.paid',
  wonAmountBase: 'reports.col.wonAmountBase',
  newMrr: 'reports.col.newMrr',
  expansionMrr: 'reports.col.expansionMrr',
  contractionMrr: 'reports.col.contractionMrr',
  churnedMrr: 'reports.col.churnedMrr',
  netNewMrr: 'reports.col.netNewMrr',
  endingMrr: 'reports.col.endingMrr',
  active: 'reports.col.active',
  trials: 'reports.col.trials',
  territory: 'reports.col.territory',
  leads: 'reports.col.leads',
  winRatePct: 'reports.col.winRatePct',
};

/**
 * The standard reports (FR-09.2). Fixed definitions; the builder is cut. Export
 * goes through `/exports` so it carries FR-12.3's row cap, watermark and audit
 * entry — it is a job, polled until the file is ready.
 */
export function ReportsPage() {
  const t = useT();
  const search = route.useSearch();
  const navigate = route.useNavigate();
  const catalogue = useQuery(reportCatalogueQuery);
  const key = search.report ?? catalogue.data?.[0]?.key;
  const range = search.range ?? '90d';
  const report = useQuery({ ...reportQuery(key ?? '', { range }), enabled: Boolean(key) });

  const [exportId, setExportId] = useState<string | null>(null);
  const job = useQuery({ ...exportQuery(exportId ?? ''), enabled: Boolean(exportId) });
  const startExport = useMutation({
    mutationFn: () => requestReportExport(key!, { range }),
    onSuccess: (result) => setExportId(result.exportId),
  });

  useEffect(() => {
    setExportId(null);
    startExport.reset();
    // A new report or range makes the previous file stale.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, range]);

  const setSearch = (patch: Partial<typeof search>) => void navigate({ search: (previous) => ({ ...previous, ...patch }), replace: true });

  const rows = useMemo<Row[]>(() => (report.data?.rows ?? []).map((row, index) => ({ ...row, __row: String(index) })), [report.data]);

  const columns = useMemo<ColumnDef<Row, unknown>[]>(() => {
    const data = report.data;
    if (!data) return [];
    return data.columns.map((column) => {
      const kind = columnKind(data.key, column);
      const numeric = kind !== 'text' || data.rows.some((row) => typeof row[column] === 'number');
      const label = COLUMN_LABEL[column];
      return {
        id: column,
        header: label ? t(label) : column,
        size: numeric ? 130 : 180,
        enableSorting: false,
        meta: { numeric },
        cell: ({ row }) => {
          const value = row.original[column];
          if (value === null || value === undefined || value === '') return <span className="text-fg-muted">{t('dashboard.none')}</span>;
          if (kind === 'money') return <span className="tabular">{money(Number(value))}</span>;
          if (kind === 'pct') return <span className="tabular">{`${String(value)}%`}</span>;
          if (typeof value === 'number') return <span className="tabular">{value.toLocaleString('en-IN')}</span>;
          return <span className="truncate">{String(value)}</span>;
        },
      };
    });
  }, [report.data, t]);

  const exporting = startExport.isPending || (exportId !== null && job.data?.status !== 'completed' && job.data?.status !== 'failed');

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex flex-wrap items-center justify-between gap-3 px-6 pb-2 pt-6">
        <h1 className="text-3xl font-semibold tracking-tight text-fg">{t('reports.title')}</h1>
        <div className="w-40">
          <Select
            value={range}
            onValueChange={(value) => setSearch({ range: value === '90d' ? undefined : (value as RangePreset) })}
            aria-label={t('dashboard.range')}
            options={RANGES.map(([value, label]) => ({ value, label: t(label) }))}
          />
        </div>
      </div>

      <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-auto p-6 lg:flex-row">
        <nav aria-label={t('reports.catalogue')} className="glass-1 h-fit shrink-0 p-2 lg:w-64">
          <ul className="flex flex-col gap-0.5">
            {(catalogue.data ?? []).map((entry) => (
              <li key={entry.key}>
                <button
                  type="button"
                  aria-current={entry.key === key ? 'page' : undefined}
                  onClick={() => setSearch({ report: entry.key })}
                  className={cn(
                    'w-full rounded-lg px-3 py-2.5 text-left text-sm transition-colors duration-fast',
                    entry.key === key ? 'bg-selected font-medium text-fg-link' : 'text-fg-secondary hover:bg-hover hover:text-fg',
                  )}
                >
                  {entry.title}
                </button>
              </li>
            ))}
          </ul>
        </nav>

        <Card className="flex min-h-0 min-w-0 flex-1 flex-col">
          <CardHeader
            title={report.data?.title ?? t('reports.pick')}
            description={report.data ? t('reports.rows', { count: report.data.rows.length }) : undefined}
            actions={
              key ? (
                job.data?.status === 'completed' && job.data.downloadUrl ? (
                  <Button variant="primary" leadingIcon={Download} onClick={() => window.open(job.data!.downloadUrl!, '_blank', 'noopener')}>
                    {t('reports.download')}
                  </Button>
                ) : (
                  <Button leadingIcon={FileDown} loading={exporting} disabled={exporting} onClick={() => startExport.mutate()}>
                    {exporting ? t('reports.exporting') : t('reports.export')}
                  </Button>
                )
              ) : null
            }
          />
          {startExport.isError || job.data?.status === 'failed' ? (
            <p role="alert" className="mx-4 mb-3 rounded-md border border-danger-border bg-danger-bg px-3 py-2 text-sm text-danger-fg">
              {t('reports.exportFailed', { error: startExport.isError ? describeError(startExport.error).title : (job.data?.error ?? '') })}
            </p>
          ) : job.data?.capped ? (
            <p role="status" className="mx-4 mb-3 text-sm text-fg-muted">
              {t('reports.exportCapped')}
            </p>
          ) : null}
          <div className="min-h-0 flex-1">
            {report.isError ? (
              <div className="p-6">
                <ErrorState title={describeError(report.error).title} onRetry={() => void report.refetch()} />
              </div>
            ) : (
              <DataTable
                className="min-h-[24rem]"
                ariaLabel={report.data?.title ?? t('reports.title')}
                data={rows}
                columns={columns}
                getRowId={(row) => row.__row}
                loading={catalogue.isPending || report.isPending}
                empty={<EmptyState icon={BarChart3} title={t('reports.empty.title')} description={t('reports.empty.body')} />}
              />
            )}
          </div>
        </Card>
      </div>
    </div>
  );
}
