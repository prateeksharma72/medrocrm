import { Badge, Button, Card, CardHeader, DatePicker, FormField, Input, Select, Skeleton, cn } from '@medro/design-system';
import { useQuery } from '@tanstack/react-query';
import { AlertTriangle, Sparkles } from 'lucide-react';
import { useState } from 'react';
import { describeError } from '../../../shared/api/client';
import { useCan } from '../../../shared/auth/me';
import { useT } from '../../../shared/i18n/useT';
import { money } from '../../deals/api';
import { daysUntil, mrrQuoteQuery, type SubscriptionRow } from '../api';
import { useCreateSubscription, useUpdateSubscription } from '../mutations';

const STATUS_TONE: Record<SubscriptionRow['status'], 'info' | 'success' | 'warning' | 'danger'> = {
  trial: 'info',
  active: 'success',
  past_due: 'warning',
  churned: 'danger',
};

/**
 * FR-03.5: the MedroWorks subscription. Headcount drives MRR from the price
 * book — the figure is quoted live as the number is typed, so nobody has to
 * know the volume break by heart — and the renewal date is shown as a countdown
 * because "in 23 days" is the part that prompts action.
 */
export function SubscriptionPanel({ accountId, subscription }: { accountId: string; subscription: SubscriptionRow | null }) {
  const t = useT();
  const can = useCan();
  const editable = can('account.write');
  const [editing, setEditing] = useState(false);

  if (!subscription && !editing) {
    return (
      <Card>
        <CardHeader title={t('accounts.subscription.title')} />
        <div className="px-4 pb-4">
          <p className="text-sm text-fg-muted">{t('accounts.subscription.none')}</p>
          {editable ? (
            <Button className="mt-3" size="sm" onClick={() => setEditing(true)}>
              {t('accounts.subscription.start')}
            </Button>
          ) : null}
        </div>
      </Card>
    );
  }

  if (editing) return <SubscriptionForm accountId={accountId} subscription={subscription} onClose={() => setEditing(false)} />;

  const renewalIn = daysUntil(subscription!.renewalDate);

  return (
    <Card>
      <CardHeader
        title={t('accounts.subscription.title')}
        actions={
          <span className="flex items-center gap-2">
            {subscription!.foundingPartner ? (
              <Badge tone="violet" icon={<Sparkles className="size-3" aria-hidden />}>
                {t('accounts.subscription.foundingPartner')}
              </Badge>
            ) : null}
            <Badge tone={STATUS_TONE[subscription!.status]}>{t(`accounts.subscription.status.${subscription!.status}`)}</Badge>
          </span>
        }
      />
      <dl className="grid grid-cols-[minmax(0,9rem)_minmax(0,1fr)] gap-x-4 px-4 pb-4 text-sm">
        <dt className="py-1.5 text-fg-muted">{t('accounts.subscription.plan')}</dt>
        <dd className="py-1.5 capitalize text-fg">{subscription!.plan}</dd>
        <dt className="py-1.5 text-fg-muted">{t('accounts.subscription.employees')}</dt>
        <dd className="tabular py-1.5 text-fg">{subscription!.employeeCount}</dd>
        <dt className="py-1.5 text-fg-muted">{t('accounts.subscription.mrr')}</dt>
        <dd className="tabular py-1.5 font-medium text-fg">
          {money(subscription!.mrr, subscription!.currency)}
          {subscription!.ratePerEmployee ? (
            <span className="ml-1 text-xs font-normal text-fg-muted">
              {t('accounts.subscription.perEmployee', { rate: money(subscription!.ratePerEmployee, subscription!.currency) })}
            </span>
          ) : null}
        </dd>
        <dt className="py-1.5 text-fg-muted">{t('accounts.subscription.renewal')}</dt>
        <dd className="tabular py-1.5 text-fg">
          {subscription!.renewalDate ? (
            <>
              {t.date(subscription!.renewalDate, { dateStyle: 'medium' })}
              {renewalIn !== null ? (
                <span className={cn('ml-2 text-xs', renewalIn < 0 ? 'text-danger-fg' : renewalIn <= 30 ? 'text-warning-fg' : 'text-fg-muted')}>
                  {renewalIn < 0 ? t('accounts.subscription.overdue', { days: Math.abs(renewalIn) }) : t('accounts.subscription.inDays', { days: renewalIn })}
                </span>
              ) : null}
            </>
          ) : (
            t('common.none')
          )}
        </dd>
        {subscription!.tenantRef ? (
          <>
            <dt className="py-1.5 text-fg-muted">{t('accounts.subscription.tenantRef')}</dt>
            <dd className="py-1.5 font-mono text-xs text-fg">{subscription!.tenantRef}</dd>
          </>
        ) : null}
      </dl>
      {editable ? (
        <div className="px-4 pb-4">
          <Button size="sm" onClick={() => setEditing(true)}>
            {t('common.edit')}
          </Button>
        </div>
      ) : null}
    </Card>
  );
}

function SubscriptionForm({ accountId, subscription, onClose }: { accountId: string; subscription: SubscriptionRow | null; onClose: () => void }) {
  const t = useT();
  const create = useCreateSubscription();
  const update = useUpdateSubscription();
  const [plan, setPlan] = useState(subscription?.plan ?? 'standard');
  const [employees, setEmployees] = useState(String(subscription?.employeeCount ?? 50));
  const [foundingPartner, setFoundingPartner] = useState(subscription?.foundingPartner ?? false);
  const [renewalDate, setRenewalDate] = useState<string | null>(subscription?.renewalDate ?? null);
  const [status, setStatus] = useState<SubscriptionRow['status']>(subscription?.status ?? 'trial');
  const [formError, setFormError] = useState<string | null>(null);

  const headcount = Number(employees);
  const quote = useQuery(mrrQuoteQuery(Number.isFinite(headcount) ? headcount : 0, foundingPartner));

  // A refusal (a renewal date that is not after the start, say) belongs on the
  // form, next to the field that caused it — not in a toast that fades.
  const onError = (error: unknown) => setFormError(describeError(error).detail ?? describeError(error).title);

  const save = () => {
    setFormError(null);
    if (subscription) {
      update.mutate(
        // The update route takes a date or nothing; clearing a renewal is not one of its moves.
        { id: subscription.id, accountId, patch: { plan, employeeCount: headcount, ...(renewalDate ? { renewalDate } : {}), status } },
        { onSuccess: onClose, onError },
      );
    } else {
      create.mutate(
        {
          accountId,
          plan,
          employeeCount: headcount,
          foundingPartner,
          status,
          startDate: new Date().toISOString().slice(0, 10),
          renewalDate,
        },
        { onSuccess: onClose, onError },
      );
    }
  };

  return (
    <Card>
      <CardHeader title={t('accounts.subscription.title')} />
      <div className="flex flex-col gap-3 px-4 pb-4">
        {formError ? (
          <p role="alert" className="flex items-start gap-2 rounded-md border border-danger-border bg-danger-bg px-3 py-2 text-sm text-danger-fg">
            <AlertTriangle className="mt-0.5 size-4 shrink-0" aria-hidden />
            {formError}
          </p>
        ) : null}
        <FormField label={t('accounts.subscription.plan')} required>
          <Select
            value={plan}
            onValueChange={setPlan}
            options={[
              { value: 'trial', label: t('accounts.subscription.planTrial') },
              { value: 'standard', label: t('accounts.subscription.planStandard') },
              { value: 'growth', label: t('accounts.subscription.planGrowth') },
            ]}
          />
        </FormField>
        <FormField label={t('accounts.subscription.employees')} required>
          <Input value={employees} inputMode="numeric" className="tabular" onChange={(event) => setEmployees(event.target.value)} />
        </FormField>
        <label className="flex items-center gap-2 text-md text-fg">
          <input
            type="checkbox"
            checked={foundingPartner}
            disabled={Boolean(subscription)}
            onChange={(event) => setFoundingPartner(event.target.checked)}
            className="size-4 rounded-sm border-line accent-[color:var(--color-action-primary)]"
          />
          {t('accounts.subscription.foundingPartner')}
        </label>

        <p className="rounded-md bg-subtle px-3 py-2 text-sm" aria-live="polite">
          {quote.isPending ? (
            <Skeleton className="h-4 w-32" />
          ) : quote.data ? (
            <span className="tabular">
              {t('accounts.subscription.quote', {
                mrr: money(quote.data.mrr),
                rate: money(quote.data.ratePerEmployee),
                basis: quote.data.basis,
              })}
            </span>
          ) : (
            <span className="text-fg-muted">{t('accounts.subscription.quoteUnavailable')}</span>
          )}
        </p>

        <FormField label={t('accounts.subscription.renewal')}>
          <DatePicker value={renewalDate} onChange={setRenewalDate} />
        </FormField>
        <FormField label={t('accounts.subscription.statusLabel')}>
          <Select
            value={status}
            onValueChange={(value) => setStatus(value as SubscriptionRow['status'])}
            options={(['trial', 'active', 'past_due', 'churned'] as const).map((value) => ({ value, label: t(`accounts.subscription.status.${value}`) }))}
          />
        </FormField>

        <div className="flex justify-end gap-2">
          <Button size="sm" onClick={onClose}>
            {t('common.cancel')}
          </Button>
          <Button size="sm" variant="primary" loading={create.isPending || update.isPending} disabled={!(headcount > 0)} onClick={save}>
            {t('common.save')}
          </Button>
        </div>
      </div>
    </Card>
  );
}
