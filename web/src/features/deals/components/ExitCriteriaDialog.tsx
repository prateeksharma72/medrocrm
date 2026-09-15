import { Button, Checkbox, Combobox, CurrencyInput, DatePicker, Dialog, DialogContent, FormField, Input, Select, cn } from '@medro/design-system';
import { useQuery } from '@tanstack/react-query';
import { AlertTriangle } from 'lucide-react';
import { useEffect, useId, useState } from 'react';
import { describeError } from '../../../shared/api/client';
import { picklistQuery } from '../../leads/api';
import { useT } from '../../../shared/i18n/useT';
import { competitorsQuery, type DealRow, type MissingItem, type Stage } from '../api';
import { useMoveStage, useUpdateDeal } from '../mutations';

/**
 * A blocker's key → the input that satisfies it. A stage's required fields and
 * FR-04.5's close evidence are the same thing to the user — something to supply
 * — but the evidence keys are camelCase, because they name deal columns rather
 * than filter fields.
 */
const INPUT_FOR: Readonly<Record<string, 'amount' | 'expected_close' | 'po_number' | 'loss_reason_id' | 'competitor'>> = {
  amount: 'amount',
  expected_close: 'expected_close',
  po_number: 'po_number',
  signedDocumentId: 'po_number',
  loss_reason_id: 'loss_reason_id',
  lossReasonId: 'loss_reason_id',
  competitor: 'competitor',
  competitorId: 'competitor',
};

/**
 * FR-04.1: a stage refuses a deal with every missing item at once, and this is
 * where the user supplies them. It doubles as the Close Won and Close Lost
 * dialogs — those stages simply require more (a PO number, a loss reason and a
 * competitor), so one dialog driven by the server's list keeps the UI and the
 * rules in step instead of hard-coding two special cases.
 */
export function ExitCriteriaDialog({
  deal,
  stage,
  missing,
  open,
  onOpenChange,
}: {
  deal: DealRow;
  stage: Stage;
  missing: readonly MissingItem[];
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const t = useT();
  const idBase = useId();
  const move = useMoveStage();
  const update = useUpdateDeal();
  const checklist = missing.filter((item) => item.kind === 'checklist');
  const inputs = new Set(missing.map((item) => INPUT_FOR[item.key]).filter(Boolean) as string[]);
  const evidence = missing.filter((item) => item.kind === 'evidence' && !INPUT_FOR[item.key]);

  // Enabled by the input the blocker maps to, not by its key: a stage's required
  // field is `loss_reason_id` while the close-evidence check names `lossReasonId`.
  const reasons = useQuery({ ...picklistQuery('loss_reason'), enabled: open && inputs.has('loss_reason_id') });
  const competitors = useQuery({ ...competitorsQuery, enabled: open && inputs.has('competitor') });

  const [amount, setAmount] = useState<number | null>(null);
  const [expectedClose, setExpectedClose] = useState<string | null>(null);
  const [poNumber, setPoNumber] = useState('');
  const [lossReasonId, setLossReasonId] = useState<string | undefined>(undefined);
  const [competitorId, setCompetitorId] = useState<string | null>(null);
  const [confirmed, setConfirmed] = useState<string[]>([]);
  const [formError, setFormError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setAmount(deal.amount ? Number(deal.amount) : null);
    setExpectedClose(deal.expectedClose ?? null);
    setPoNumber(deal.poNumber ?? '');
    setLossReasonId(undefined);
    setCompetitorId(deal.competitorId ?? null);
    setConfirmed([]);
    setFormError(null);
    // Only when the dialog opens: saving the amount updates the deal, and
    // re-running this would wipe the boxes the user has already ticked.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const needs = (key: string) => inputs.has(key);
  const ready =
    (!needs('amount') || (amount ?? 0) > 0) &&
    (!needs('expected_close') || Boolean(expectedClose)) &&
    (!needs('po_number') || poNumber.trim() !== '') &&
    (!needs('loss_reason_id') || Boolean(lossReasonId)) &&
    (!needs('competitor') || Boolean(competitorId)) &&
    checklist.every((item) => confirmed.includes(item.key));

  const submit = async () => {
    setFormError(null);
    try {
      // Amount and close date belong to the deal, not the move: saving them
      // first means the record is correct even if the move is still refused.
      const patch = {
        ...(needs('amount') && amount !== null ? { amount } : {}),
        ...(needs('expected_close') && expectedClose ? { expectedClose } : {}),
      };
      if (Object.keys(patch).length > 0) await update.mutateAsync({ id: deal.id, patch });

      const result = await move.mutateAsync({
        id: deal.id,
        stageKey: stage.key,
        stageId: stage.id,
        checklistConfirmed: confirmed,
        ...(needs('po_number') ? { poNumber: poNumber.trim() } : {}),
        ...(needs('loss_reason_id') && lossReasonId ? { lossReasonId } : {}),
        ...(needs('competitor') && competitorId ? { competitorId } : {}),
      });

      if (result.moved) onOpenChange(false);
      else setFormError(result.missing?.map((item) => item.detail).join(' ') ?? t('deals.exit.stillBlocked'));
    } catch (error) {
      const described = describeError(error);
      setFormError(described.detail ?? described.title);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      {open ? (
        <DialogContent
          title={stage.kind === 'won' ? t('deals.exit.wonTitle') : stage.kind === 'lost' ? t('deals.exit.lostTitle') : t('deals.exit.title', { stage: stage.name })}
          description={t('deals.exit.description', { stage: stage.name })}
          footer={
            <>
              <Button onClick={() => onOpenChange(false)}>{t('common.cancel')}</Button>
              <Button variant="primary" disabled={!ready} loading={move.isPending || update.isPending} onClick={() => void submit()}>
                {stage.kind === 'won' ? t('deals.exit.confirmWon') : stage.kind === 'lost' ? t('deals.exit.confirmLost') : t('deals.exit.confirm')}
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

            {needs('amount') ? (
              <FormField label={t('deals.field.amount')} required>
                <CurrencyInput value={amount} onChange={setAmount} currency={deal.currency} />
              </FormField>
            ) : null}
            {needs('expected_close') ? (
              <FormField label={t('deals.field.expectedClose')} required>
                <DatePicker value={expectedClose} onChange={setExpectedClose} />
              </FormField>
            ) : null}
            {needs('po_number') ? (
              <FormField label={t('deals.field.poNumber')} required help={t('deals.exit.poHelp')}>
                <Input value={poNumber} maxLength={120} onChange={(event) => setPoNumber(event.target.value)} />
              </FormField>
            ) : null}
            {needs('loss_reason_id') ? (
              <FormField label={t('deals.field.lossReason')} required>
                <Select
                  value={lossReasonId}
                  onValueChange={setLossReasonId}
                  placeholder={t('deals.exit.lossReasonPlaceholder')}
                  options={(reasons.data ?? []).map((reason) => ({ value: reason.id, label: reason.label }))}
                />
              </FormField>
            ) : null}
            {needs('competitor') ? (
              <FormField label={t('deals.field.competitor')} required>
                <Combobox
                  value={competitorId}
                  onChange={setCompetitorId}
                  options={(competitors.data ?? []).map((competitor) => ({ value: competitor.id, label: competitor.name }))}
                  searchPlaceholder={t('deals.exit.competitorPlaceholder')}
                />
              </FormField>
            ) : null}

            {checklist.length > 0 ? (
              <fieldset className="flex flex-col gap-2">
                <legend className="mb-1 text-sm font-medium text-fg">{t('deals.exit.checklist')}</legend>
                {checklist.map((item) => (
                  <div key={item.key} className="flex items-start gap-2">
                    <Checkbox
                      id={`${idBase}-${item.key}`}
                      checked={confirmed.includes(item.key)}
                      onCheckedChange={(checked) =>
                        setConfirmed((current) => (checked === true ? [...current, item.key] : current.filter((key) => key !== item.key)))
                      }
                    />
                    <label htmlFor={`${idBase}-${item.key}`} className="text-sm text-fg-secondary">
                      {item.detail}
                    </label>
                  </div>
                ))}
              </fieldset>
            ) : null}

            {evidence.length > 0 ? (
              <ul className={cn('flex flex-col gap-1 rounded-md border border-warning-border bg-warning-bg p-3 text-sm text-warning-fg')}>
                {evidence.map((item) => (
                  <li key={item.key}>{item.detail}</li>
                ))}
              </ul>
            ) : null}
          </div>
        </DialogContent>
      ) : null}
    </Dialog>
  );
}
