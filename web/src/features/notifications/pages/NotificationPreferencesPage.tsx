import { Badge, Card, Switch, useToast } from '@medro/design-system';
import { useSuspenseQuery } from '@tanstack/react-query';
import { describeError } from '../../../shared/api/client';
import type { MessageKey } from '../../../shared/i18n/messages';
import { useT } from '../../../shared/i18n/useT';
import { OFFERED_CHANNELS, preferencesQuery, useSetPreference, type OfferedChannel } from '../api';

const CHANNEL_LABEL: Record<OfferedChannel, MessageKey> = {
  in_app: 'notifications.channel.in_app',
  email: 'notifications.channel.email',
};

const EVENT_LABEL: Record<string, MessageKey> = {
  'lead.assigned': 'notifications.event.leadAssigned',
  'sla.breached': 'notifications.event.slaBreached',
  'task.due': 'notifications.event.taskDue',
  'task.assigned': 'notifications.event.taskAssigned',
  mention: 'notifications.event.mention',
  'deal.won': 'notifications.event.dealWon',
  'deal.lost': 'notifications.event.dealLost',
  'deal.idle': 'notifications.event.dealIdle',
  'subscription.renewal_due': 'notifications.event.renewalDue',
  'lead.converted': 'notifications.event.leadConverted',
  'quote.approval_requested': 'notifications.event.approvalRequested',
  'quote.approved': 'notifications.event.quoteApproved',
  'quote.rejected': 'notifications.event.quoteRejected',
};

/**
 * FR-13.1: per-event, per-channel preferences. In-app and email only — push is
 * the cut PWA and Slack is an interface without an implementation (CLAUDE.md).
 */
export function NotificationPreferencesPage() {
  const t = useT();
  const toast = useToast();
  const { data: preferences } = useSuspenseQuery(preferencesQuery);
  const setPreference = useSetPreference();

  return (
    <div className="flex flex-col gap-4 px-6 pb-6 pt-4">
      <div>
        <h1 className="text-3xl font-semibold tracking-tight text-fg">{t('notifications.preferences.title')}</h1>
        <p className="mt-1 text-sm text-fg-muted">{t('notifications.preferences.help')}</p>
      </div>

      <Card className="max-w-3xl overflow-x-auto">
        <table className="w-full text-sm">
          <caption className="sr-only">{t('notifications.preferences.title')}</caption>
          <thead>
            <tr className="border-b border-line text-left text-xs text-fg-secondary">
              <th scope="col" className="px-4 py-2 font-medium">
                {t('notifications.preferences.event')}
              </th>
              {OFFERED_CHANNELS.map((channel) => (
                <th key={channel} scope="col" className="w-24 px-4 py-2 text-center font-medium">
                  {t(CHANNEL_LABEL[channel])}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {preferences.map((preference) => {
              const label = EVENT_LABEL[preference.eventType] ? t(EVENT_LABEL[preference.eventType]!) : preference.label;
              return (
                <tr key={preference.eventType} className="border-b border-line last:border-b-0">
                  <th scope="row" className="px-4 py-3 text-left font-normal">
                    <span className="text-fg">{label}</span>
                    {preference.urgent ? (
                      <span className="ml-2 inline-flex align-middle">
                        <Badge tone="warning">{t('notifications.preferences.immediate')}</Badge>
                      </span>
                    ) : null}
                  </th>
                  {OFFERED_CHANNELS.map((channel) => (
                    <td key={channel} className="px-4 py-3 text-center">
                      <Switch
                        checked={preference.channels[channel]}
                        aria-label={t('notifications.preferences.toggle', { event: label, channel: t(CHANNEL_LABEL[channel]) })}
                        onCheckedChange={(enabled) =>
                          setPreference.mutate(
                            { eventType: preference.eventType, channel, enabled },
                            { onError: (error) => toast({ title: describeError(error).title, tone: 'danger' }) },
                          )
                        }
                      />
                    </td>
                  ))}
                </tr>
              );
            })}
          </tbody>
        </table>
      </Card>

      <p className="max-w-3xl text-xs text-fg-muted">{t('notifications.preferences.digest')}</p>
    </div>
  );
}
