import { Badge, Button, Card, CardHeader, Dialog, DialogContent, FormField, IconButton, Input, Select, Skeleton, Textarea, useToast } from '@medro/design-system';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { getRouteApi } from '@tanstack/react-router';
import { ArrowDown, ArrowUp, Plus } from 'lucide-react';
import { useState } from 'react';
import { api, describeError } from '../../../shared/api/client';
import { useT } from '../../../shared/i18n/useT';
import { pipelinesWithStagesQuery, type Stage } from '../../deals/api';
import { toKey } from '../api';

const route = getRouteApi('/app/settings/pipelines');

type Kind = Stage['kind'];

/**
 * FR-04.1: stages, their order, win probability, stale-after days, and the
 * exit criteria (required fields and checklist) the board enforces on a move.
 */
export function PipelinesPage() {
  const t = useT();
  const toast = useToast();
  const queryClient = useQueryClient();
  const search = route.useSearch();
  const navigate = route.useNavigate();
  const pipelines = useQuery(pipelinesWithStagesQuery);
  const pipeline = pipelines.data?.find((entry) => entry.key === search.pipeline) ?? pipelines.data?.[0];
  const stages = [...(pipeline?.stages ?? [])].sort((a, b) => a.position - b.position);
  const [editing, setEditing] = useState<Stage | 'new' | null>(null);

  // Swapping through a parking position keeps two stages from ever sharing one.
  const move = useMutation({
    mutationFn: async ({ stage, other }: { stage: Stage; other: Stage }) => {
      await api.patch('/api/v1/pipelines/stages/{id}', { path: { id: stage.id }, body: { position: 999 } });
      await api.patch('/api/v1/pipelines/stages/{id}', { path: { id: other.id }, body: { position: stage.position } });
      await api.patch('/api/v1/pipelines/stages/{id}', { path: { id: stage.id }, body: { position: other.position } });
    },
    onError: (error) => toast({ title: describeError(error).title, tone: 'danger' }),
    onSettled: () => void queryClient.invalidateQueries({ queryKey: ['pipelines'] }),
  });

  return (
    <div className="flex flex-col gap-4 px-6 pb-6 pt-4">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-3xl font-semibold tracking-tight text-fg">{t('settings.pipelines.title')}</h1>
          <p className="mt-1 text-sm text-fg-muted">{t('settings.pipelines.help')}</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <div className="w-56">
            <Select
              value={pipeline?.key}
              onValueChange={(key) => void navigate({ search: { pipeline: key }, replace: true })}
              aria-label={t('settings.pipelines.pipeline')}
              options={(pipelines.data ?? []).map((entry) => ({ value: entry.key, label: entry.name }))}
            />
          </div>
          <Button variant="primary" leadingIcon={Plus} disabled={!pipeline} onClick={() => setEditing('new')}>
            {t('settings.pipelines.addStage')}
          </Button>
        </div>
      </div>

      <Card className="max-w-4xl">
        <CardHeader title={pipeline?.name ?? t('settings.pipelines.pipeline')} description={t('settings.pipelines.stageCount', { count: stages.length })} />
        {pipelines.isPending ? (
          <div className="px-4 pb-4">
            <Skeleton className="h-40" />
          </div>
        ) : (
          <ol aria-label={t('settings.pipelines.stages')} className="flex flex-col px-4 pb-4">
            {stages.map((stage, index) => (
              <li key={stage.id} className="flex flex-wrap items-center gap-3 border-b border-line py-3 last:border-b-0">
                <span className="tabular w-6 text-right text-sm text-fg-secondary">{index + 1}</span>
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-sm font-medium text-fg">{stage.name}</span>
                    {stage.kind === 'won' ? <Badge tone="success">{t('settings.pipelines.kind.won')}</Badge> : null}
                    {stage.kind === 'lost' ? <Badge tone="danger">{t('settings.pipelines.kind.lost')}</Badge> : null}
                  </div>
                  <p className="text-xs text-fg-secondary">
                    {t('settings.pipelines.stageMeta', { probability: stage.probability, fields: stage.requiredFields.length, checklist: stage.checklist.length })}
                    {stage.stagnationDays ? ` · ${t('settings.pipelines.stagnation', { days: stage.stagnationDays })}` : ''}
                  </p>
                </div>
                <div className="flex items-center gap-1">
                  <IconButton
                    icon={ArrowUp}
                    label={t('settings.pipelines.moveUp', { name: stage.name })}
                    disabled={index === 0 || move.isPending}
                    onClick={() => move.mutate({ stage, other: stages[index - 1]! })}
                  />
                  <IconButton
                    icon={ArrowDown}
                    label={t('settings.pipelines.moveDown', { name: stage.name })}
                    disabled={index === stages.length - 1 || move.isPending}
                    onClick={() => move.mutate({ stage, other: stages[index + 1]! })}
                  />
                  <Button size="sm" onClick={() => setEditing(stage)}>
                    {t('common.edit')}
                  </Button>
                </div>
              </li>
            ))}
          </ol>
        )}
      </Card>

      {editing && pipeline ? (
        <StageDialog
          pipelineKey={pipeline.key}
          stage={editing === 'new' ? null : editing}
          nextPosition={Math.max(0, ...stages.map((stage) => stage.position)) + 1}
          onClose={() => setEditing(null)}
        />
      ) : null}
    </div>
  );
}

const lines = (text: string) =>
  text
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean);

function StageDialog({ pipelineKey, stage, nextPosition, onClose }: { pipelineKey: string; stage: Stage | null; nextPosition: number; onClose: () => void }) {
  const t = useT();
  const toast = useToast();
  const queryClient = useQueryClient();
  const [name, setName] = useState(stage?.name ?? '');
  const [probability, setProbability] = useState(String(stage?.probability ?? 10));
  const [stagnation, setStagnation] = useState(stage?.stagnationDays ? String(stage.stagnationDays) : '');
  const [checklist, setChecklist] = useState((stage?.checklist ?? []).join('\n'));
  const [requiredFields, setRequiredFields] = useState((stage?.requiredFields ?? []).join('\n'));
  const [kind, setKind] = useState<Kind>(stage?.kind ?? 'open');

  const probabilityValid = /^\d{1,3}$/.test(probability) && Number(probability) <= 100;
  const stagnationValid = stagnation.trim() === '' || (/^\d{1,3}$/.test(stagnation) && Number(stagnation) >= 1 && Number(stagnation) <= 365);

  const save = useMutation({
    mutationFn: async () => {
      const common = {
        name: name.trim(),
        probability: Number(probability),
        checklist: lines(checklist),
        requiredFields: lines(requiredFields),
        stagnationDays: stagnation.trim() ? Number(stagnation) : null,
      };
      if (stage) {
        await api.patch('/api/v1/pipelines/stages/{id}', { path: { id: stage.id }, body: common });
      } else {
        await api.post('/api/v1/pipelines/{key}/stages', {
          path: { key: pipelineKey },
          body: { ...common, key: toKey(name, 'stage'), position: Math.min(nextPosition, 998), kind },
        });
      }
    },
    onSuccess: () => {
      toast({ title: t('settings.pipelines.saved'), tone: 'success' });
      void queryClient.invalidateQueries({ queryKey: ['pipelines'] });
      onClose();
    },
  });
  const problem = save.isError ? describeError(save.error) : null;

  return (
    <Dialog open onOpenChange={(open) => (open ? undefined : onClose())}>
      <DialogContent
        title={stage ? t('settings.pipelines.editTitle', { name: stage.name }) : t('settings.pipelines.newTitle')}
        footer={
          <>
            <Button onClick={onClose}>{t('common.cancel')}</Button>
            <Button variant="primary" loading={save.isPending} disabled={!name.trim() || !probabilityValid || !stagnationValid} onClick={() => save.mutate()}>
              {t('common.save')}
            </Button>
          </>
        }
      >
        <div className="flex flex-col gap-3">
          <FormField label={t('settings.pipelines.name')} required>
            <Input value={name} maxLength={120} onChange={(event) => setName(event.target.value)} />
          </FormField>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <FormField label={t('settings.pipelines.probability')} required error={probabilityValid ? undefined : t('settings.pipelines.probabilityInvalid')}>
              <Input value={probability} inputMode="numeric" className="tabular" onChange={(event) => setProbability(event.target.value)} />
            </FormField>
            <FormField
              label={t('settings.pipelines.stagnationDays')}
              help={t('settings.pipelines.stagnationHelp')}
              error={stagnationValid ? undefined : t('settings.pipelines.stagnationInvalid')}
            >
              <Input value={stagnation} inputMode="numeric" className="tabular" onChange={(event) => setStagnation(event.target.value)} />
            </FormField>
          </div>
          {stage ? null : (
            <FormField label={t('settings.pipelines.kind')}>
              <Select
                value={kind}
                onValueChange={(value) => setKind(value as Kind)}
                options={[
                  { value: 'open', label: t('settings.pipelines.kind.open') },
                  { value: 'won', label: t('settings.pipelines.kind.won') },
                  { value: 'lost', label: t('settings.pipelines.kind.lost') },
                ]}
              />
            </FormField>
          )}
          <FormField label={t('settings.pipelines.checklist')} help={t('settings.pipelines.onePerLine')}>
            <Textarea rows={3} value={checklist} onChange={(event) => setChecklist(event.target.value)} />
          </FormField>
          <FormField label={t('settings.pipelines.requiredFields')} help={t('settings.pipelines.requiredFieldsHelp')}>
            <Textarea rows={2} value={requiredFields} onChange={(event) => setRequiredFields(event.target.value)} />
          </FormField>
          {problem ? (
            <p role="alert" className="text-sm text-danger-fg">
              {problem.detail ?? problem.title}
            </p>
          ) : null}
        </div>
      </DialogContent>
    </Dialog>
  );
}
