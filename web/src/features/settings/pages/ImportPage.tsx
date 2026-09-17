import { Badge, Button, Card, CardHeader, FormField, Input, Select, Skeleton, cn, type Tone } from '@medro/design-system';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Download, Upload } from 'lucide-react';
import { useState } from 'react';
import { api, describeError } from '../../../shared/api/client';
import { uploadImportFile } from '../../../shared/api/upload';
import type { MessageKey } from '../../../shared/i18n/messages';
import { useT } from '../../../shared/i18n/useT';
import {
  LEAD_IMPORT_FIELDS,
  importBatchQuery,
  leadSourcesAdminQuery,
  type ImportMapping,
  type ImportPlan,
  type ImportPreview,
  type ImportStatus,
  type ImportUpload,
  type LeadImportField,
} from '../api';

type Step = 'upload' | 'map' | 'run';
const SKIP = '__skip';

const STEP_LABEL: Record<Step, MessageKey> = {
  upload: 'settings.import.step.upload',
  map: 'settings.import.step.map',
  run: 'settings.import.step.run',
};

const FIELD_LABEL: Record<LeadImportField, MessageKey> = {
  firstName: 'settings.import.field.firstName',
  lastName: 'settings.import.field.lastName',
  company: 'settings.import.field.company',
  email: 'settings.import.field.email',
  secondaryEmail: 'settings.import.field.secondaryEmail',
  phone: 'settings.import.field.phone',
  secondaryPhone: 'settings.import.field.secondaryPhone',
  linkedinUrl: 'settings.import.field.linkedinUrl',
  website: 'settings.import.field.website',
  campaign: 'settings.import.field.campaign',
  businessLine: 'settings.import.field.businessLine',
  subSource: 'settings.import.field.subSource',
  territory: 'settings.import.field.territory',
  serviceInterest: 'settings.import.field.serviceInterest',
};

const STATUS_LABEL: Record<ImportStatus, MessageKey> = {
  uploaded: 'settings.import.status.uploaded',
  queued: 'settings.import.status.queued',
  running: 'settings.import.status.running',
  completed: 'settings.import.status.completed',
  failed: 'settings.import.status.failed',
  rolled_back: 'settings.import.status.rolled_back',
};

const STATUS_TONE: Record<ImportStatus, Tone> = {
  uploaded: 'neutral',
  queued: 'info',
  running: 'info',
  completed: 'success',
  failed: 'danger',
  rolled_back: 'warning',
};

const COUNTS = ['created', 'updated', 'merged', 'skipped', 'failed'] as const;
const COUNT_LABEL: Record<(typeof COUNTS)[number], MessageKey> = {
  created: 'settings.import.count.created',
  updated: 'settings.import.count.updated',
  merged: 'settings.import.count.merged',
  skipped: 'settings.import.count.skipped',
  failed: 'settings.import.count.failed',
};

/**
 * FR-12.2: upload, map columns, preview against the whole file, run as a job,
 * and roll a finished import back. The preview and the run validate with the
 * same server function, so the error count shown is the count the run will hit.
 */
export function ImportPage() {
  const t = useT();
  const queryClient = useQueryClient();
  const sources = useQuery(leadSourcesAdminQuery);
  const [file, setFile] = useState<File | null>(null);
  const [upload, setUpload] = useState<ImportUpload | null>(null);
  const [mapping, setMapping] = useState<ImportMapping>({});
  const [sourceId, setSourceId] = useState<string | undefined>(undefined);
  const [businessLine, setBusinessLine] = useState<ImportPlan['defaults']['businessLine']>('services');
  const [dedupe, setDedupe] = useState<ImportPlan['dedupeStrategy']>('skip');
  const [batchId, setBatchId] = useState<string | null>(null);

  const sendFile = useMutation({
    mutationFn: async (chosen: File) => (await uploadImportFile(chosen)) as ImportUpload,
    onSuccess: (result) => {
      setUpload(result);
      setMapping(result.suggestedMapping ?? {});
    },
  });

  const plan = (): ImportPlan => ({
    mapping: Object.fromEntries(Object.entries(mapping).filter(([, header]) => Boolean(header))) as Record<string, string>,
    defaults: { sourceId: sourceId!, businessLine },
    dedupeStrategy: dedupe,
  });

  const preview = useMutation({
    mutationFn: async () => (await api.post('/api/v1/imports/{id}/preview', { path: { id: upload!.batchId }, body: plan() })) as ImportPreview,
  });

  const run = useMutation({
    mutationFn: async () => (await api.post('/api/v1/imports/{id}/run', { path: { id: upload!.batchId }, body: plan() })) as { batchId: string },
    onSuccess: (result) => setBatchId(result.batchId),
  });

  const batch = useQuery({ ...importBatchQuery(batchId ?? ''), enabled: Boolean(batchId) });

  const rollback = useMutation({
    mutationFn: () => api.post('/api/v1/imports/{id}/rollback', { path: { id: batchId! } }),
    onSettled: () => void queryClient.invalidateQueries({ queryKey: ['imports', batchId] }),
  });

  const reset = () => {
    setFile(null);
    setUpload(null);
    setMapping({});
    setBatchId(null);
    sendFile.reset();
    preview.reset();
    run.reset();
    rollback.reset();
  };

  const step: Step = batchId ? 'run' : upload ? 'map' : 'upload';
  const uploadProblem = sendFile.isError ? describeError(sendFile.error) : null;
  const planProblem = preview.isError ? describeError(preview.error) : run.isError ? describeError(run.error) : null;
  const current = batch.data;

  return (
    <div className="flex flex-col gap-4 px-6 pb-6 pt-4">
      <div>
        <h1 className="text-3xl font-semibold tracking-tight text-fg">{t('settings.import.title')}</h1>
        <p className="mt-1 max-w-3xl text-sm text-fg-muted">{t('settings.import.help')}</p>
      </div>

      <ol aria-label={t('settings.import.steps')} className="flex flex-wrap gap-2 text-sm">
        {(Object.keys(STEP_LABEL) as Step[]).map((key, index) => (
          <li
            key={key}
            aria-current={step === key ? 'step' : undefined}
            className={cn(
              'flex items-center gap-2 rounded-full border px-3 py-1',
              step === key ? 'border-action bg-selected font-medium text-fg-link' : 'border-line text-fg-secondary',
            )}
          >
            <span className="tabular">{index + 1}</span>
            {t(STEP_LABEL[key])}
          </li>
        ))}
      </ol>

      {step === 'upload' ? (
        <Card className="flex max-w-2xl flex-col gap-3 p-4">
          <FormField
            label={t('settings.import.file')}
            help={t('settings.import.fileHelp')}
            error={uploadProblem ? (uploadProblem.fieldErrors?.file ?? uploadProblem.detail ?? uploadProblem.title) : undefined}
          >
            <Input type="file" accept=".csv,.xlsx" onChange={(event) => setFile(event.target.files?.[0] ?? null)} />
          </FormField>
          <div>
            <Button variant="primary" leadingIcon={Upload} disabled={!file} loading={sendFile.isPending} onClick={() => file && sendFile.mutate(file)}>
              {t('settings.import.upload')}
            </Button>
          </div>
        </Card>
      ) : null}

      {step === 'map' && upload ? (
        <>
          <Card className="max-w-4xl">
            <CardHeader title={t('settings.import.mapTitle', { filename: upload.filename })} description={t('settings.import.rows', { count: upload.totalRows })} />
            <div className="grid grid-cols-1 gap-3 px-4 pb-4 md:grid-cols-2">
              {LEAD_IMPORT_FIELDS.map((field) => (
                <FormField key={field} label={t(FIELD_LABEL[field])}>
                  <Select
                    value={mapping[field] ?? SKIP}
                    onValueChange={(header) => {
                      setMapping((previous) => ({ ...previous, [field]: header === SKIP ? undefined : header }));
                      preview.reset();
                    }}
                    options={[{ value: SKIP, label: t('settings.import.skip') }, ...upload.headers.map((header) => ({ value: header, label: header }))]}
                  />
                </FormField>
              ))}
            </div>
          </Card>

          <Card className="max-w-4xl">
            <CardHeader title={t('settings.import.defaults')} description={t('settings.import.defaultsHelp')} />
            <div className="grid grid-cols-1 gap-3 px-4 pb-4 md:grid-cols-3">
              <FormField label={t('settings.import.source')} required>
                <Select
                  value={sourceId}
                  onValueChange={(value) => {
                    setSourceId(value);
                    preview.reset();
                  }}
                  placeholder={t('settings.import.sourcePlaceholder')}
                  options={(sources.data ?? []).filter((source) => source.active).map((source) => ({ value: source.id, label: source.name }))}
                />
              </FormField>
              <FormField label={t('settings.import.businessLine')}>
                <Select
                  value={businessLine}
                  onValueChange={(value) => {
                    setBusinessLine(value as ImportPlan['defaults']['businessLine']);
                    preview.reset();
                  }}
                  options={[
                    { value: 'services', label: t('leads.bl.services') },
                    { value: 'medroworks', label: t('leads.bl.medroworks') },
                    { value: 'both', label: t('leads.bl.both') },
                  ]}
                />
              </FormField>
              <FormField label={t('settings.import.dedupe')} help={t('settings.import.dedupeHelp')}>
                <Select
                  value={dedupe}
                  onValueChange={(value) => setDedupe(value as ImportPlan['dedupeStrategy'])}
                  options={[
                    { value: 'skip', label: t('settings.import.dedupe.skip') },
                    { value: 'update', label: t('settings.import.dedupe.update') },
                    { value: 'merge', label: t('settings.import.dedupe.merge') },
                  ]}
                />
              </FormField>
            </div>
          </Card>

          {preview.data ? <PreviewCard preview={preview.data} /> : null}
          {planProblem ? (
            <p role="alert" className="max-w-4xl rounded-md border border-danger-border bg-danger-bg px-3 py-2 text-sm text-danger-fg">
              {planProblem.detail ?? planProblem.title}
            </p>
          ) : null}

          <div className="flex flex-wrap gap-2">
            <Button onClick={reset}>{t('settings.import.startOver')}</Button>
            <Button loading={preview.isPending} disabled={!sourceId} onClick={() => preview.mutate()}>
              {t('settings.import.preview')}
            </Button>
            <Button variant="primary" loading={run.isPending} disabled={!sourceId || !preview.data || preview.data.validRows === 0} onClick={() => run.mutate()}>
              {t('settings.import.run', { count: preview.data?.validRows ?? 0 })}
            </Button>
          </div>
        </>
      ) : null}

      {step === 'run' ? (
        <Card className="max-w-2xl">
          <CardHeader
            title={t('settings.import.runTitle', { filename: upload?.filename ?? '' })}
            actions={current ? <Badge tone={STATUS_TONE[current.status] ?? 'neutral'}>{t(STATUS_LABEL[current.status] ?? 'settings.import.status.running')}</Badge> : null}
          />
          <div className="flex flex-col gap-3 px-4 pb-4">
            {current ? (
              <>
                <p className="tabular text-sm text-fg">{t('settings.import.progress', { processed: current.processedRows ?? 0, total: current.totalRows })}</p>
                <div
                  className="h-2 overflow-hidden rounded-full bg-inset"
                  role="progressbar"
                  aria-label={t('settings.import.progressLabel')}
                  aria-valuemin={0}
                  aria-valuemax={current.totalRows}
                  aria-valuenow={current.processedRows ?? 0}
                >
                  <div className="h-full rounded-full bg-action" style={{ width: `${current.totalRows > 0 ? (100 * (current.processedRows ?? 0)) / current.totalRows : 0}%` }} />
                </div>
                <dl className="grid grid-cols-2 gap-2 text-sm sm:grid-cols-5">
                  {COUNTS.map((key) => (
                    <div key={key}>
                      <dt className="text-xs text-fg-secondary">{t(COUNT_LABEL[key])}</dt>
                      <dd className="tabular font-medium text-fg">{current.counts[key] ?? 0}</dd>
                    </div>
                  ))}
                </dl>
                {current.error ? (
                  <p role="alert" className="text-sm text-danger-fg">
                    {current.error}
                  </p>
                ) : null}
                {rollback.isError ? (
                  <p role="alert" className="text-sm text-danger-fg">
                    {describeError(rollback.error).detail ?? describeError(rollback.error).title}
                  </p>
                ) : null}
                <div className="flex flex-wrap gap-2">
                  {current.errorFileUrl ? (
                    <Button leadingIcon={Download} onClick={() => window.open(current.errorFileUrl!, '_blank', 'noopener')}>
                      {t('settings.import.errorFile')}
                    </Button>
                  ) : null}
                  {current.status === 'completed' ? (
                    <Button variant="danger" loading={rollback.isPending} onClick={() => rollback.mutate()}>
                      {t('settings.import.rollback')}
                    </Button>
                  ) : null}
                  {current.status === 'completed' || current.status === 'failed' || current.status === 'rolled_back' ? (
                    <Button onClick={reset}>{t('settings.import.another')}</Button>
                  ) : null}
                </div>
              </>
            ) : (
              <Skeleton className="h-24" />
            )}
          </div>
        </Card>
      ) : null}
    </div>
  );
}

function PreviewCard({ preview }: { preview: ImportPreview }) {
  const t = useT();
  const stats: ReadonlyArray<[MessageKey, number, boolean]> = [
    ['settings.import.valid', preview.validRows, false],
    ['settings.import.errors', preview.errorRows, true],
    ['settings.import.duplicates', preview.previewDuplicateRows, false],
  ];

  return (
    <Card className="max-w-4xl">
      <CardHeader title={t('settings.import.previewTitle')} />
      <div className="grid grid-cols-1 gap-3 px-4 sm:grid-cols-3">
        {stats.map(([label, value, danger]) => (
          <section key={label} aria-label={t(label)} className="rounded-md border border-line p-3">
            <p className="text-xs text-fg-secondary">{t(label)}</p>
            <p className={cn('tabular text-xl font-semibold', danger && value > 0 ? 'text-danger-fg' : 'text-fg')}>{value}</p>
          </section>
        ))}
      </div>
      {Object.keys(preview.errorsByField).length > 0 ? (
        <ul aria-label={t('settings.import.errorsByField')} className="flex flex-col gap-1 px-4 pt-3 text-sm">
          {Object.entries(preview.errorsByField).map(([field, count]) => (
            <li key={field} className="text-danger-fg">
              {t('settings.import.fieldErrors', { field, count })}
            </li>
          ))}
        </ul>
      ) : null}
      <div className="overflow-x-auto p-4">
        <table className="w-full text-sm">
          <caption className="sr-only">{t('settings.import.previewTitle')}</caption>
          <thead>
            <tr className="border-b border-line text-left text-xs text-fg-secondary">
              <th scope="col" className="py-2 pr-3 font-medium">
                {t('settings.import.row')}
              </th>
              <th scope="col" className="py-2 pr-3 font-medium">
                {t('settings.import.record')}
              </th>
              <th scope="col" className="py-2 font-medium">
                {t('settings.import.outcome')}
              </th>
            </tr>
          </thead>
          <tbody>
            {preview.rows.slice(0, 20).map((row) => {
              const input = (row.input ?? {}) as Record<string, unknown>;
              const name = [input.firstName, input.lastName].filter(Boolean).join(' ') || String(input.company ?? '');
              return (
                <tr key={row.rowNumber} className="border-b border-line last:border-b-0">
                  <td className="tabular py-2 pr-3 text-fg-secondary">{row.rowNumber}</td>
                  <td className="py-2 pr-3 text-fg">{name || t('common.none')}</td>
                  <td className="py-2">
                    {row.errors.length > 0 ? (
                      <span className="text-danger-fg">{row.errors.map((error) => `${error.field}: ${error.detail}`).join('; ')}</span>
                    ) : row.duplicateOf ? (
                      <span className="text-fg-secondary">{t('settings.import.duplicate')}</span>
                    ) : (
                      <span className="text-fg">{t('settings.import.ready')}</span>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </Card>
  );
}
