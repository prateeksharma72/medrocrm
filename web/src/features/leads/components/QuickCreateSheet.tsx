import { zodResolver } from '@hookform/resolvers/zod';
import { Button, Drawer, FormField, Input, Select } from '@medro/design-system';
import { createLeadRequestSchema, duplicateCheckRequestSchema } from '@medro/shared';
import { useQuery } from '@tanstack/react-query';
import { Link, useNavigate } from '@tanstack/react-router';
import { AlertTriangle, Loader2 } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { Controller, useForm, useWatch } from 'react-hook-form';
import { z } from 'zod';
import { api, describeError } from '../../../shared/api/client';
import { useT } from '../../../shared/i18n/useT';
import { leadName, sourcesQuery, type DuplicateCandidate } from '../api';
import { useCreateLead } from '../mutations';
import { LeadStatusPill } from './cells';

interface DuplicateCheck {
  readonly duplicates: DuplicateCandidate[];
  readonly hiddenBlocking: number;
  readonly canCreateAnyway: boolean;
}

function useDebounced<T>(value: T, delayMs: number): T {
  const [debounced, setDebounced] = useState(value);
  useEffect(() => {
    const id = window.setTimeout(() => setDebounced(value), delayMs);
    return () => window.clearTimeout(id);
  }, [value, delayMs]);
  return debounced;
}

const blank = (value: string) => (value.trim() === '' ? null : value.trim());

/**
 * FR-02.1 quick create in a side sheet, with FR-02.4's duplicate warning live
 * while typing. The payload is validated by the shared `createLeadRequestSchema`
 * — the server's own schema — before it is sent.
 */
export function QuickCreateSheet({ onClose }: { onClose: () => void }) {
  const t = useT();
  const navigate = useNavigate();
  const create = useCreateLead();
  const sources = useQuery(sourcesQuery);

  const formSchema = useMemo(
    () =>
      z
        .object({
          firstName: z.string().max(120),
          lastName: z.string().max(120),
          company: z.string().max(200),
          email: z.string().max(320),
          phone: z.string().max(40),
          linkedinUrl: z.string().max(500),
          website: z.string().max(500),
          sourceId: z.string().uuid(t('leads.create.sourceRequired')),
          subSourceId: z.string(),
          businessLine: z.enum(['services', 'medroworks', 'both']),
          campaign: z.string().max(200),
        })
        .superRefine((value, ctx) => {
          if (!value.firstName.trim() && !value.lastName.trim() && !value.company.trim()) {
            ctx.addIssue({ code: 'custom', path: ['company'], message: t('leads.create.nameOrCompany') });
          }
          if (!value.email.trim() && !value.phone.trim() && !value.linkedinUrl.trim()) {
            ctx.addIssue({ code: 'custom', path: ['email'], message: t('leads.create.channelRequired') });
          }
          if (value.email.trim() && !z.string().email().safeParse(value.email.trim()).success) {
            ctx.addIssue({ code: 'custom', path: ['email'], message: t('leads.create.invalidEmail') });
          }
        }),
    [t],
  );
  type FormValues = z.infer<typeof formSchema>;

  const form = useForm<FormValues>({
    resolver: zodResolver(formSchema),
    defaultValues: { firstName: '', lastName: '', company: '', email: '', phone: '', linkedinUrl: '', website: '', sourceId: '', subSourceId: '', businessLine: 'services', campaign: '' },
  });

  // --- live duplicate check (FR-02.4) ---
  const [firstName, lastName, company, email, phone, website, sourceId] = useWatch({
    control: form.control,
    name: ['firstName', 'lastName', 'company', 'email', 'phone', 'website', 'sourceId'],
  });
  const probe = useDebounced(
    duplicateCheckRequestSchema.parse({
      firstName: blank(firstName),
      lastName: blank(lastName),
      company: blank(company),
      emails: email.trim() ? [email.trim()] : [],
      phones: phone.trim() ? [phone.trim()] : [],
      website: blank(website),
    }),
    400,
  );
  const probeUseful = (probe.emails?.length ?? 0) > 0 || (probe.phones?.length ?? 0) > 0 || Boolean(probe.website) || Boolean((probe.firstName || probe.lastName) && probe.company);
  const check = useQuery({
    queryKey: ['leads', 'duplicate-check', probe],
    queryFn: async () => (await api.post('/api/v1/leads/duplicate-check', { body: probe })) as DuplicateCheck,
    enabled: probeUseful,
    staleTime: 30_000,
    meta: { silent: true },
  });

  const duplicates = probeUseful ? (check.data?.duplicates ?? []) : [];
  const hiddenBlocking = probeUseful ? (check.data?.hiddenBlocking ?? 0) : 0;
  const blocking = hiddenBlocking > 0 || duplicates.some((candidate) => candidate.reason === 'email' || candidate.reason === 'phone');
  const canOverride = check.data?.canCreateAnyway ?? false;

  const subSources = sources.data?.find((source) => source.id === sourceId)?.subSources ?? [];

  const onSubmit = form.handleSubmit(async (values) => {
    const body = createLeadRequestSchema.parse({
      firstName: blank(values.firstName),
      lastName: blank(values.lastName),
      company: blank(values.company),
      emails: values.email.trim() ? [values.email.trim()] : [],
      phones: values.phone.trim() ? [values.phone.trim()] : [],
      linkedinUrl: blank(values.linkedinUrl),
      website: blank(values.website),
      sourceId: values.sourceId,
      subSourceId: values.subSourceId || null,
      businessLine: values.businessLine,
      campaign: blank(values.campaign),
      ...(blocking && canOverride ? { createAnyway: true } : {}),
    });
    try {
      const result = await create.mutateAsync(body);
      if ('blocked' in result) {
        void check.refetch();
        return;
      }
      onClose();
      void navigate({ to: '/leads/$leadId', params: { leadId: result.leadId } });
    } catch (error) {
      const described = describeError(error);
      const fieldMap: Record<string, keyof FormValues> = { emails: 'email', phones: 'phone', company: 'company', sourceId: 'sourceId', businessLine: 'businessLine', linkedinUrl: 'linkedinUrl', website: 'website' };
      for (const [field, message] of Object.entries(described.fieldErrors ?? {})) {
        const target = fieldMap[field];
        if (target) form.setError(target, { message });
      }
    }
  });

  const errors = form.formState.errors;

  return (
    <Drawer
      open
      onOpenChange={(open) => (open ? undefined : onClose())}
      title={t('leads.create.title')}
      description={t('leads.create.description')}
      footer={
        <div className="flex w-full items-center justify-end gap-2">
          <Button onClick={onClose}>{t('common.cancel')}</Button>
          <Button
            type="submit"
            form="quick-create-lead"
            variant={blocking ? 'danger' : 'primary'}
            loading={form.formState.isSubmitting}
            disabled={blocking && !canOverride}
          >
            {blocking && canOverride ? t('leads.create.anyway') : t('leads.create.submit')}
          </Button>
        </div>
      }
    >
      <form id="quick-create-lead" onSubmit={onSubmit} noValidate className="flex flex-col gap-4">
        <div className="grid grid-cols-2 gap-3">
          <FormField label={t('leads.create.firstName')}>
            <Input autoComplete="off" {...form.register('firstName')} />
          </FormField>
          <FormField label={t('leads.create.lastName')}>
            <Input autoComplete="off" {...form.register('lastName')} />
          </FormField>
        </div>
        <FormField label={t('leads.create.company')} error={errors.company?.message}>
          <Input autoComplete="off" {...form.register('company')} />
        </FormField>
        <FormField label={t('leads.create.email')} error={errors.email?.message}>
          <Input type="email" autoComplete="off" {...form.register('email')} />
        </FormField>
        <FormField label={t('leads.create.phone')} error={errors.phone?.message}>
          <Input type="tel" autoComplete="off" placeholder="+91 98765 43210" {...form.register('phone')} />
        </FormField>

        {probeUseful && (check.isFetching || duplicates.length > 0 || hiddenBlocking > 0) ? (
          <div
            role="status"
            aria-live="polite"
            className={
              blocking
                ? 'rounded-md border border-danger-border bg-danger-bg p-3 text-sm text-danger-fg'
                : duplicates.length > 0
                  ? 'rounded-md border border-warning-border bg-warning-bg p-3 text-sm text-warning-fg'
                  : 'flex items-center gap-2 text-sm text-fg-muted'
            }
          >
            {check.isFetching && duplicates.length === 0 && hiddenBlocking === 0 ? (
              <>
                <Loader2 className="size-4 animate-spin" aria-hidden />
                {t('leads.create.checking')}
              </>
            ) : (
              <>
                <p className="flex items-center gap-2 font-medium">
                  <AlertTriangle className="size-4 shrink-0" aria-hidden />
                  {t('leads.dup.title')}
                </p>
                {duplicates.length > 0 ? (
                  <ul className="mt-2 flex flex-col gap-1.5">
                    {duplicates.slice(0, 5).map((candidate) => (
                      <li key={candidate.leadId} className="flex items-center justify-between gap-2">
                        <Link to="/leads/$leadId" params={{ leadId: candidate.leadId }} onClick={onClose} className="truncate font-medium underline-offset-2 hover:underline">
                          {leadName(candidate)}
                        </Link>
                        <LeadStatusPill status={candidate.status} />
                      </li>
                    ))}
                  </ul>
                ) : null}
                {hiddenBlocking > 0 ? <p className="mt-2">{t('leads.create.hidden', { count: hiddenBlocking })}</p> : null}
                {blocking && !canOverride ? <p className="mt-2">{t('leads.create.blockedManagerOnly')}</p> : null}
              </>
            )}
          </div>
        ) : null}

        <FormField label={t('leads.create.linkedin')} error={errors.linkedinUrl?.message}>
          <Input type="url" autoComplete="off" {...form.register('linkedinUrl')} />
        </FormField>
        <FormField label={t('leads.create.website')} error={errors.website?.message}>
          <Input type="url" autoComplete="off" {...form.register('website')} />
        </FormField>

        <div className="grid grid-cols-2 gap-3">
          <Controller
            control={form.control}
            name="sourceId"
            render={({ field }) => (
              <FormField label={t('leads.create.source')} required error={errors.sourceId?.message}>
                <Select
                  value={field.value || undefined}
                  onValueChange={(value) => {
                    field.onChange(value);
                    form.setValue('subSourceId', '');
                  }}
                  placeholder={t('leads.create.sourcePlaceholder')}
                  options={(sources.data ?? []).filter((source) => source.active).map((source) => ({ value: source.id, label: source.name }))}
                />
              </FormField>
            )}
          />
          <Controller
            control={form.control}
            name="subSourceId"
            render={({ field }) => (
              <FormField label={t('leads.create.subSource')}>
                <Select
                  value={field.value || undefined}
                  onValueChange={field.onChange}
                  disabled={subSources.length === 0}
                  placeholder={t('leads.create.subSourcePlaceholder')}
                  options={subSources.filter((source) => source.active).map((source) => ({ value: source.id, label: source.name }))}
                />
              </FormField>
            )}
          />
        </div>

        <div className="grid grid-cols-2 gap-3">
          <Controller
            control={form.control}
            name="businessLine"
            render={({ field }) => (
              <FormField label={t('leads.create.businessLine')} required>
                <Select
                  value={field.value}
                  onValueChange={field.onChange}
                  options={[
                    { value: 'services', label: t('leads.bl.services') },
                    { value: 'medroworks', label: t('leads.bl.medroworks') },
                    { value: 'both', label: t('leads.bl.both') },
                  ]}
                />
              </FormField>
            )}
          />
          <FormField label={t('leads.create.campaign')}>
            <Input autoComplete="off" {...form.register('campaign')} />
          </FormField>
        </div>
      </form>
    </Drawer>
  );
}
