import { Button, Card, CardHeader, Checkbox, DatePicker, FormField, Input, Textarea, cn } from '@medro/design-system';
import { qualificationRequestSchema } from '@medro/shared';
import { queryOptions, useQuery } from '@tanstack/react-query';
import { CheckCircle2, Circle } from 'lucide-react';
import { useEffect, useId, useMemo } from 'react';
import { Controller, useForm, useWatch } from 'react-hook-form';
import { api } from '../../../shared/api/client';
import { useT } from '../../../shared/i18n/useT';
import type { LeadRecord } from '../api';
import { useSaveQualification } from '../mutations';

interface ScoringRule {
  readonly id: string;
  readonly bucket: 'icp' | 'engagement';
  readonly key: string;
  readonly label: string;
  readonly active: boolean;
}

/** The ICP checklist is the tenant's own ICP scoring criteria (FR-02.9), so the two cannot drift apart. */
const icpRulesQuery = queryOptions({
  queryKey: ['scoring-rules'],
  queryFn: async () => (await api.get('/api/v1/admin/lead/scoring-rules')) as ScoringRule[],
  staleTime: 10 * 60_000,
  select: (rules: ScoringRule[]) => rules.filter((rule) => rule.bucket === 'icp' && rule.active),
});

interface FormValues {
  budget: string;
  authority: string;
  need: string;
  timeline: string;
  painPoints: string;
  currentTool: string;
  decisionDate: string | null;
  competitor: string;
  icpChecklist: Record<string, boolean>;
}

const BANT = ['budget', 'authority', 'need', 'timeline'] as const;

function valuesOf(lead: LeadRecord): FormValues {
  return {
    budget: lead.budget ?? '',
    authority: lead.authority ?? '',
    need: lead.need ?? '',
    timeline: lead.timeline ?? '',
    painPoints: lead.painPoints ?? '',
    currentTool: lead.currentTool ?? '',
    decisionDate: lead.decisionDate ?? null,
    competitor: lead.competitor ?? '',
    icpChecklist: Object.fromEntries(Object.entries(lead.icpChecklist ?? {}).map(([key, value]) => [key, value === true])),
  };
}

/**
 * FR-02.12 qualification panel. The BANT gate is shown as progress because it
 * is what stands between the lead and Qualified; the server enforces it on
 * every route to Qualified, this only makes it visible.
 */
export function QualificationPanel({ lead, editable }: { lead: LeadRecord; editable: boolean }) {
  const t = useT();
  const idBase = useId();
  const save = useSaveQualification();
  const rules = useQuery(icpRulesQuery);
  const defaults = useMemo(() => valuesOf(lead), [lead]);
  const form = useForm<FormValues>({ defaultValues: defaults });

  // A server refresh (another tab, a merge) resets the form unless the user is mid-edit.
  useEffect(() => {
    if (!form.formState.isDirty) form.reset(defaults);
  }, [defaults, form]);

  const bant = useWatch({ control: form.control, name: [...BANT] });
  const complete = bant.filter((value) => value.trim() !== '').length;

  const blank = (value: string) => (value.trim() === '' ? null : value.trim());
  const onSubmit = form.handleSubmit((values) => {
    const body = qualificationRequestSchema.parse({
      budget: blank(values.budget),
      authority: blank(values.authority),
      need: blank(values.need),
      timeline: blank(values.timeline),
      painPoints: blank(values.painPoints),
      currentTool: blank(values.currentTool),
      decisionDate: values.decisionDate,
      competitor: blank(values.competitor),
      icpChecklist: values.icpChecklist,
    });
    save.mutate({ id: lead.id, body }, { onSuccess: () => form.reset(values) });
  });

  const labels = { budget: t('leads.field.budget'), authority: t('leads.field.authority'), need: t('leads.field.need'), timeline: t('leads.field.timeline') };

  return (
    <Card>
      <CardHeader
        title={t('leads.qual.title')}
        actions={
          <span
            className={cn('tabular inline-flex items-center gap-1 text-xs font-medium', complete === 4 ? 'text-success-fg' : 'text-fg-muted')}
            aria-live="polite"
          >
            {complete === 4 ? <CheckCircle2 className="size-3.5" aria-hidden /> : <Circle className="size-3.5" aria-hidden />}
            {complete === 4 ? t('leads.qual.bantComplete') : t('leads.qual.bantProgress', { count: complete })}
          </span>
        }
      />
      <form onSubmit={onSubmit} className="flex flex-col gap-3 px-4 pb-4">
        <div aria-hidden className="grid grid-cols-4 gap-1">
          {bant.map((value, index) => (
            <span key={BANT[index]} className={cn('h-1 rounded-full transition-colors duration-base', value.trim() !== '' ? 'bg-success' : 'bg-inset')} />
          ))}
        </div>

        {BANT.map((field) => (
          <FormField key={field} label={labels[field]} required>
            <Textarea rows={2} disabled={!editable} {...form.register(field)} />
          </FormField>
        ))}

        <fieldset className="flex flex-col gap-2">
          <legend className="mb-1 text-sm font-medium text-fg">{t('leads.qual.icp')}</legend>
          {(rules.data ?? []).length === 0 ? (
            <p className="text-sm text-fg-muted">{t('leads.qual.icpEmpty')}</p>
          ) : (
            rules.data!.map((rule) => (
              <Controller
                key={rule.key}
                control={form.control}
                name={`icpChecklist.${rule.key}`}
                render={({ field }) => (
                  <div className="flex items-center gap-2">
                    <Checkbox
                      id={`${idBase}-${rule.key}`}
                      disabled={!editable}
                      checked={field.value === true}
                      onCheckedChange={(checked) => field.onChange(checked === true)}
                    />
                    <label htmlFor={`${idBase}-${rule.key}`} className="text-sm text-fg-secondary">
                      {rule.label}
                    </label>
                  </div>
                )}
              />
            ))
          )}
        </fieldset>

        <FormField label={t('leads.field.painPoints')}>
          <Textarea rows={2} disabled={!editable} {...form.register('painPoints')} />
        </FormField>
        <div className="grid grid-cols-2 gap-3">
          <FormField label={t('leads.field.currentTool')}>
            <Input disabled={!editable} {...form.register('currentTool')} />
          </FormField>
          <FormField label={t('leads.field.competitor')}>
            <Input disabled={!editable} {...form.register('competitor')} />
          </FormField>
        </div>
        <Controller
          control={form.control}
          name="decisionDate"
          render={({ field }) => (
            <FormField label={t('leads.field.decisionDate')}>
              <DatePicker disabled={!editable} value={field.value} onChange={field.onChange} />
            </FormField>
          )}
        />

        {editable ? (
          <div className="flex items-center justify-end gap-2">
            {form.formState.isDirty ? (
              <Button type="button" variant="ghost" size="sm" onClick={() => form.reset(defaults)}>
                {t('common.cancel')}
              </Button>
            ) : null}
            <Button type="submit" size="sm" variant="primary" disabled={!form.formState.isDirty} loading={save.isPending}>
              {t('leads.qual.save')}
            </Button>
          </div>
        ) : null}
      </form>
    </Card>
  );
}
