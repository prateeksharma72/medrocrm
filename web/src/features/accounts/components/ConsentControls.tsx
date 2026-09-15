import { Badge, Button, Card, CardHeader, Dialog, DialogContent, FormField, Input, Select, Switch, cn } from '@medro/design-system';
import { BadgeCheck, BellOff } from 'lucide-react';
import { useState } from 'react';
import { useCan } from '../../../shared/auth/me';
import type { MessageKey } from '../../../shared/i18n/messages';
import { useT } from '../../../shared/i18n/useT';
import { CONSENT_BASES, CONSENT_CHANNELS, type ConsentBasis, type ConsentChannel, type ContactDetail } from '../api';
import { useRecordConsent } from '../mutations';

const CHANNEL_LABEL: Record<ConsentChannel, MessageKey> = {
  email: 'contacts.channel.email',
  whatsapp: 'contacts.channel.whatsapp',
  call: 'contacts.channel.call',
  sms: 'contacts.channel.sms',
};

const BASIS_LABEL: Record<ConsentBasis, MessageKey> = {
  consent: 'contacts.basis.consent',
  legitimate_interest: 'contacts.basis.legitimateInterest',
  contract: 'contacts.basis.contract',
  legal_obligation: 'contacts.basis.legalObligation',
};

/**
 * FR-03.7: consent per channel, each change carrying its lawful basis and its
 * source, with the history kept. A switch alone would lose the "why", which is
 * the part that matters when someone asks later — so flipping one asks for it.
 */
export function ConsentControls({ contact }: { contact: ContactDetail }) {
  const t = useT();
  const can = useCan();
  const record = useRecordConsent();
  const editable = can('contact.write');
  const [pending, setPending] = useState<{ channel: ConsentChannel; granted: boolean } | null>(null);
  const [basis, setBasis] = useState<ConsentBasis>('consent');
  const [source, setSource] = useState('crm');
  const [note, setNote] = useState('');

  const current: Record<ConsentChannel, boolean> = {
    email: contact.consentEmail,
    whatsapp: contact.consentWhatsapp,
    call: contact.consentCall,
    // The server tracks SMS in the history only; the latest entry is the state.
    sms: contact.consent.find((entry) => entry.channel === 'sms')?.granted ?? false,
  };

  const unsubscribed = contact.unsubscribedAt !== null;

  const submit = () => {
    if (!pending) return;
    record.mutate(
      { id: contact.id, channel: pending.channel, granted: pending.granted, basis, source: source.trim() || 'crm', note: note.trim() || null },
      {
        onSuccess: () => {
          setPending(null);
          setNote('');
        },
      },
    );
  };

  return (
    <Card>
      <CardHeader
        title={t('contacts.consent.title')}
        description={t('contacts.consent.help')}
        actions={
          unsubscribed ? (
            <Badge tone="danger" icon={<BellOff className="size-3" aria-hidden />}>
              {t('contacts.consent.unsubscribed')}
            </Badge>
          ) : null
        }
      />
      <div className="flex flex-col gap-3 px-4 pb-4">
        <ul className="flex flex-col gap-2">
          {CONSENT_CHANNELS.map((channel) => (
            <li key={channel} className="flex items-center justify-between gap-3">
              <span className="text-sm text-fg">{t(CHANNEL_LABEL[channel])}</span>
              <Switch
                checked={current[channel]}
                disabled={!editable}
                aria-label={t('contacts.consent.toggle', { channel: t(CHANNEL_LABEL[channel]) })}
                onCheckedChange={(next) => {
                  setBasis(next ? 'consent' : 'consent');
                  setPending({ channel, granted: next });
                }}
              />
            </li>
          ))}
        </ul>

        {contact.consent.length > 0 ? (
          <div>
            <h4 className="mb-1.5 mt-2 text-xs font-medium uppercase tracking-wide text-fg-muted">{t('contacts.consent.history')}</h4>
            <ol className="flex flex-col gap-1.5">
              {contact.consent.slice(0, 8).map((entry, index) => (
                <li key={`${entry.channel}-${entry.occurredAt}-${index}`} className="flex items-start gap-2 text-sm">
                  <BadgeCheck className={cn('mt-0.5 size-3.5 shrink-0', entry.granted ? 'text-success' : 'text-fg-muted')} aria-hidden />
                  <span className="min-w-0">
                    <span className="text-fg">
                      {t(entry.granted ? 'contacts.consent.grantedOn' : 'contacts.consent.withdrawnOn', {
                        channel: t(CHANNEL_LABEL[entry.channel]),
                        basis: t(BASIS_LABEL[entry.basis]),
                      })}
                    </span>
                    <span className="tabular block text-xs text-fg-muted">
                      {[entry.source, t.date(entry.occurredAt, { dateStyle: 'medium' })].filter(Boolean).join(' · ')}
                    </span>
                  </span>
                </li>
              ))}
            </ol>
          </div>
        ) : null}
      </div>

      <Dialog open={pending !== null} onOpenChange={(open) => (open ? undefined : setPending(null))}>
        {pending ? (
          <DialogContent
            size="sm"
            title={pending.granted ? t('contacts.consent.grantTitle') : t('contacts.consent.withdrawTitle')}
            description={t('contacts.consent.dialogHelp', { channel: t(CHANNEL_LABEL[pending.channel]) })}
            footer={
              <>
                <Button onClick={() => setPending(null)}>{t('common.cancel')}</Button>
                <Button variant="primary" loading={record.isPending} onClick={submit}>
                  {t('contacts.consent.record')}
                </Button>
              </>
            }
          >
            <div className="flex flex-col gap-3">
              <FormField label={t('contacts.consent.basis')} required>
                <Select
                  value={basis}
                  onValueChange={(value) => setBasis(value as ConsentBasis)}
                  options={CONSENT_BASES.map((value) => ({ value, label: t(BASIS_LABEL[value]) }))}
                />
              </FormField>
              <FormField label={t('contacts.consent.source')} required help={t('contacts.consent.sourceHelp')}>
                <Input value={source} maxLength={60} onChange={(event) => setSource(event.target.value)} />
              </FormField>
              <FormField label={t('contacts.consent.note')}>
                <Input value={note} maxLength={1000} onChange={(event) => setNote(event.target.value)} />
              </FormField>
            </div>
          </DialogContent>
        ) : null}
      </Dialog>
    </Card>
  );
}
