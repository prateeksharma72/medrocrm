import { Button, Combobox, CurrencyInput, DatePicker, Dialog, DialogContent, FormField, Input, Select, cn } from '@medro/design-system';
import { convertLeadRequestSchema } from '@medro/shared';
import { useQuery } from '@tanstack/react-query';
import { AlertTriangle } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { api, describeError } from '../../../shared/api/client';
import { useT } from '../../../shared/i18n/useT';
import { leadName, pipelinesQuery, type LeadRecord } from '../api';
import { useConvertLead } from '../mutations';

interface AccountOption {
  readonly id: string;
  readonly name: string;
  readonly hqCountry: string | null;
}

function useDebounced<T>(value: T, delayMs: number): T {
  const [debounced, setDebounced] = useState(value);
  useEffect(() => {
    const id = window.setTimeout(() => setDebounced(value), delayMs);
    return () => window.clearTimeout(id);
  }, [value, delayMs]);
  return debounced;
}

/**
 * FR-02.13: convert to Contact + Account + Opportunity. The account is either
 * created from the lead (matched by domain on the server when one exists) or
 * picked; the pipeline follows the lead's business line.
 */
export function ConvertDialog({ lead, open, onOpenChange }: { lead: LeadRecord; open: boolean; onOpenChange: (open: boolean) => void }) {
  const t = useT();
  const convert = useConvertLead();
  const [accountMode, setAccountMode] = useState<'new' | 'existing'>('new');
  const [accountId, setAccountId] = useState<string | null>(null);
  const [term, setTerm] = useState('');
  const debounced = useDebounced(term.replace(/,/g, ' ').trim(), 250);
  const [pipelineKey, setPipelineKey] = useState<string | undefined>(undefined);
  const [formError, setFormError] = useState<string | null>(null);
  const [name, setName] = useState('');
  const [amount, setAmount] = useState<number | null>(null);
  const [currency, setCurrency] = useState('INR');
  const [close, setClose] = useState<string | null>(null);

  const pipelines = useQuery({ ...pipelinesQuery, enabled: open });
  const accounts = useQuery({
    queryKey: ['accounts', 'picker', debounced],
    queryFn: async () =>
      (await api.get('/api/v1/accounts', { query: { limit: 20, ...(debounced ? { filter: `name:like:${debounced}` } : {}) } })) as { items: AccountOption[] },
    enabled: open && accountMode === 'existing',
  });

  const eligible = useMemo(
    () => (pipelines.data ?? []).filter((pipeline) => pipeline.active && (lead.businessLine === 'both' || pipeline.businessLine === lead.businessLine)),
    [pipelines.data, lead.businessLine],
  );

  useEffect(() => {
    if (open && !pipelineKey && eligible[0]) setPipelineKey(eligible[0].key);
  }, [open, pipelineKey, eligible]);

  const pipelineName = eligible.find((pipeline) => pipeline.key === pipelineKey)?.name;
  const suggestedName = [lead.company ?? leadName(lead), pipelineName].filter(Boolean).join(' — ');

  const submit = () => {
    setFormError(null);
    const body = convertLeadRequestSchema.parse({
      pipelineKey,
      accountId: accountMode === 'existing' ? accountId : null,
      opportunityName: name.trim() || suggestedName || null,
      ...(amount !== null ? { amount, currency } : {}),
      expectedClose: close,
    });
    convert.mutate(
      { id: lead.id, body },
      {
        onSuccess: () => onOpenChange(false),
        // A refusal belongs where the user is looking — "assign an owner first"
        // is actionable, and a toast that fades is not.
        onError: (error) => {
          const described = describeError(error);
          setFormError(Object.values(described.fieldErrors ?? {})[0] ?? described.detail ?? described.title);
        },
      },
    );
  };

  const segment = (mode: 'new' | 'existing', label: string) => (
    <button
      type="button"
      aria-pressed={accountMode === mode}
      onClick={() => setAccountMode(mode)}
      className={cn(
        'h-8 flex-1 rounded-md px-3 text-sm font-medium transition-colors duration-fast',
        accountMode === mode ? 'bg-surface/85 text-fg shadow-sm' : 'text-fg-secondary hover:text-fg',
      )}
    >
      {label}
    </button>
  );

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      {open ? (
        <DialogContent
          title={t('leads.convert.title')}
          description={t('leads.convert.description')}
          footer={
            <>
              <Button onClick={() => onOpenChange(false)}>{t('common.cancel')}</Button>
              <Button
                variant="primary"
                loading={convert.isPending}
                disabled={!pipelineKey || (accountMode === 'existing' && !accountId)}
                onClick={submit}
              >
                {t('leads.convert.submit')}
              </Button>
            </>
          }
        >
          <div className="flex flex-col gap-4">
            {formError ? (
              <p role="alert" className="flex items-start gap-2 rounded-md border border-danger-border bg-danger-bg px-3 py-2 text-sm text-danger-fg">
                <AlertTriangle className="mt-0.5 size-4 shrink-0" aria-hidden />
                {formError}
              </p>
            ) : null}
            <FormField label={t('leads.convert.account')} required>
              <div role="group" className="flex gap-1 rounded-lg bg-inset p-1">
                {segment('new', t('leads.convert.accountNew'))}
                {segment('existing', t('leads.convert.accountExisting'))}
              </div>
            </FormField>
            {accountMode === 'existing' ? (
              <FormField label={t('leads.convert.accountSearch')} required>
                <Combobox
                  value={accountId}
                  onChange={(value) => setAccountId(value)}
                  onSearch={setTerm}
                  loading={accounts.isFetching}
                  options={(accounts.data?.items ?? []).map((account) => ({ value: account.id, label: account.name }))}
                  emptyText={t('leads.convert.accountNone')}
                  searchPlaceholder={t('leads.convert.accountSearch')}
                />
              </FormField>
            ) : null}
            <FormField label={t('leads.convert.pipeline')} required>
              <Select value={pipelineKey} onValueChange={setPipelineKey} options={eligible.map((pipeline) => ({ value: pipeline.key, label: pipeline.name }))} />
            </FormField>
            <FormField label={t('leads.convert.dealName')}>
              <Input value={name} placeholder={suggestedName} maxLength={200} onChange={(event) => setName(event.target.value)} />
            </FormField>
            <div className="grid grid-cols-2 gap-3">
              <FormField label={t('leads.convert.amount')}>
                <CurrencyInput value={amount} onChange={setAmount} currency={currency} onCurrencyChange={setCurrency} />
              </FormField>
              <FormField label={t('leads.convert.close')}>
                <DatePicker value={close} onChange={setClose} />
              </FormField>
            </div>
          </div>
        </DialogContent>
      ) : null}
    </Dialog>
  );
}
