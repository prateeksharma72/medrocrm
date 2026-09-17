import { Button, DatePicker, Dialog, DialogContent, FormField, Menu, Select, StatusPill, type MenuItem } from '@medro/design-system';
import { useQuery } from '@tanstack/react-query';
import { ChevronDown } from 'lucide-react';
import { useState } from 'react';
import { useCanOnRecord } from '../../../shared/auth/me';
import { useT } from '../../../shared/i18n/useT';
import { LEAD_TRANSITIONS, picklistQuery, type LeadRecord, type LeadStatus } from '../api';
import { useChangeLeadStatus } from '../mutations';
import { STATUS_LABEL } from './cells';

type StatusLead = Pick<LeadRecord, 'id' | 'status' | 'budget' | 'authority' | 'need' | 'timeline' | 'ownerId' | 'ownerTeamId'>;

export function isBantComplete(lead: Pick<LeadRecord, 'budget' | 'authority' | 'need' | 'timeline'>): boolean {
  return [lead.budget, lead.authority, lead.need, lead.timeline].every((value) => (value ?? '').trim() !== '');
}

/**
 * FR-02.6: the status pill is the control. It offers only legal moves; the two
 * that need more (Unqualified → reason, Nurture → date) ask for it; Qualified
 * is held back until BANT is complete (FR-02.12); Converted hands off to the
 * convert flow. The change is optimistic and rolls back on refusal.
 */
export function StatusControl({ lead, onConvert }: { lead: StatusLead; onConvert: () => void }) {
  const t = useT();
  const canOnRecord = useCanOnRecord();
  const change = useChangeLeadStatus();
  const [dialog, setDialog] = useState<'unqualified' | 'nurture' | null>(null);
  const [reasonId, setReasonId] = useState<string | undefined>(undefined);
  const [until, setUntil] = useState<string | null>(null);
  const reasons = useQuery({ ...picklistQuery('unqualified_reason'), enabled: dialog === 'unqualified' });

  const pill = <StatusPill kind="lead" value={lead.status} label={t(STATUS_LABEL[lead.status])} />;
  const moves = LEAD_TRANSITIONS[lead.status];
  if (!canOnRecord('lead.write', lead) || moves.length === 0) return pill;

  const bant = isBantComplete(lead);
  const pick = (to: LeadStatus) => {
    if (to === 'unqualified' || to === 'nurture') {
      setReasonId(undefined);
      setUntil(null);
      setDialog(to);
    } else if (to === 'converted') {
      onConvert();
    } else {
      change.mutate({ id: lead.id, status: to });
    }
  };

  const items: MenuItem[] = moves.map((to) => ({
    key: to,
    label: t(STATUS_LABEL[to]),
    disabled: to === 'qualified' && !bant,
    onSelect: () => pick(to),
  }));

  const submit = () => {
    if (dialog === 'unqualified' && reasonId) {
      change.mutate({ id: lead.id, status: 'unqualified', unqualifiedReasonId: reasonId }, { onSuccess: () => setDialog(null) });
    } else if (dialog === 'nurture' && until) {
      change.mutate({ id: lead.id, status: 'nurture', nurtureUntil: until }, { onSuccess: () => setDialog(null) });
    }
  };

  return (
    <>
      <Menu
        align="start"
        {...(moves.includes('qualified') && !bant ? { label: t('leads.status.bantMissing') } : {})}
        items={items}
        trigger={
          <button
            type="button"
            aria-label={`${t('leads.status.change')}: ${t(STATUS_LABEL[lead.status])}`}
            className="inline-flex items-center gap-1 rounded-full transition-opacity duration-fast hover:opacity-80"
          >
            {pill}
            <ChevronDown className="size-3.5 text-fg-muted" aria-hidden />
          </button>
        }
      />

      <Dialog open={dialog !== null} onOpenChange={(open) => (open ? undefined : setDialog(null))}>
        {dialog ? (
          <DialogContent
            size="sm"
            title={dialog === 'unqualified' ? t('leads.status.unqualifiedTitle') : t('leads.status.nurtureTitle')}
            footer={
              <>
                <Button onClick={() => setDialog(null)}>{t('common.cancel')}</Button>
                <Button
                  variant="primary"
                  loading={change.isPending}
                  disabled={dialog === 'unqualified' ? !reasonId : !until}
                  onClick={submit}
                >
                  {t('leads.status.confirm')}
                </Button>
              </>
            }
          >
            {dialog === 'unqualified' ? (
              <FormField label={t('leads.status.reason')} required>
                <Select
                  value={reasonId}
                  onValueChange={setReasonId}
                  placeholder={t('leads.status.reasonPlaceholder')}
                  options={(reasons.data ?? []).map((reason) => ({ value: reason.id, label: reason.label }))}
                />
              </FormField>
            ) : (
              <FormField label={t('leads.status.nurtureUntil')} required help={t('leads.status.nurtureHelp')}>
                <DatePicker value={until} onChange={setUntil} />
              </FormField>
            )}
          </DialogContent>
        ) : null}
      </Dialog>
    </>
  );
}
