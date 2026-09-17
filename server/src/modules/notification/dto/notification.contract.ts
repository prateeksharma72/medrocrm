/**
 * The notification catalogue and the mail port (FR-13.1, FR-13.2, ADR-06).
 *
 * FR-13.2 lists what the system notifies about. The MVP ships the subset that
 * has producers today — WhatsApp, email-reply and integration-health events are
 * cut or unbuilt, and a catalogue entry with no producer is a preference toggle
 * that does nothing.
 */
export const NOTIFICATION_CHANNELS = ['in_app', 'email', 'push', 'slack'] as const;
export type NotificationChannel = (typeof NOTIFICATION_CHANNELS)[number];

export interface NotificationDefinition {
  /** Stable key, stored on the row and on the preference. */
  readonly key: string;
  readonly label: string;
  /**
   * Sent immediately on every channel, ignoring the digest.
   *
   * FR-13.1 names two: an SLA breach and an @mention. Both are things where a
   * fifteen-minute delay defeats the point of sending anything.
   */
  readonly urgent: boolean;
  /** Channels this is delivered on unless the user has said otherwise. */
  readonly defaultChannels: readonly NotificationChannel[];
}

/**
 * The MVP catalogue.
 *
 * Defaults are deliberately conservative on email: a CRM that emails about
 * every lead assignment trains people to filter it, and then the SLA breach
 * gets filtered too.
 */
export const NOTIFICATION_CATALOGUE: readonly NotificationDefinition[] = [
  {
    key: 'lead.assigned',
    label: 'A lead is assigned to you',
    urgent: false,
    defaultChannels: ['in_app'],
  },
  {
    key: 'lead.unassigned',
    label: 'A lead is left unassigned because every rep is at their cap',
    urgent: false,
    defaultChannels: ['in_app'],
  },
  {
    key: 'sla.breached',
    label: 'A first-response SLA is breached',
    urgent: true,
    defaultChannels: ['in_app', 'email'],
  },
  {
    key: 'task.due',
    label: 'A task is due',
    urgent: false,
    defaultChannels: ['in_app'],
  },
  {
    key: 'task.assigned',
    label: 'A task is assigned to you',
    urgent: false,
    defaultChannels: ['in_app'],
  },
  {
    key: 'mention',
    label: 'You are mentioned in a note',
    urgent: true,
    defaultChannels: ['in_app', 'email'],
  },
  {
    key: 'deal.won',
    label: 'A deal is won',
    urgent: false,
    defaultChannels: ['in_app'],
  },
  {
    key: 'deal.lost',
    label: 'A deal is lost',
    urgent: false,
    defaultChannels: ['in_app'],
  },
  {
    key: 'deal.idle',
    label: 'A deal has gone quiet',
    urgent: false,
    defaultChannels: ['in_app', 'email'],
  },
  {
    key: 'subscription.renewal_due',
    label: 'A subscription is up for renewal',
    urgent: false,
    defaultChannels: ['in_app', 'email'],
  },
  {
    key: 'lead.converted',
    label: 'A lead is converted',
    urgent: false,
    defaultChannels: ['in_app'],
  },
  // FR-07.4. Email by default on all three: an approval is someone else waiting,
  // and a quote the customer asked for sits unsent until it is decided.
  {
    key: 'quote.approval_requested',
    label: 'A quote needs your approval',
    urgent: false,
    defaultChannels: ['in_app', 'email'],
  },
  {
    key: 'quote.approved',
    label: 'Your quote is approved',
    urgent: false,
    defaultChannels: ['in_app', 'email'],
  },
  {
    key: 'quote.rejected',
    label: 'Your quote is rejected',
    urgent: false,
    defaultChannels: ['in_app', 'email'],
  },
];

const BY_KEY = new Map(NOTIFICATION_CATALOGUE.map((entry) => [entry.key, entry]));

export function notificationDefinition(
  key: string,
): NotificationDefinition | undefined {
  return BY_KEY.get(key);
}

/**
 * The mail port (ADR-06).
 *
 * SMTP to MailHog locally, SES in production. No provider type crosses this
 * line, and the sandbox implementation is what makes "no real email ever leaves
 * a local or staging environment" (CLAUDE.md) a property of the wiring rather
 * than a rule someone has to remember.
 */
export interface MailMessage {
  readonly to: string;
  readonly subject: string;
  readonly text: string;
  readonly html?: string | undefined;
}

export interface MailSender {
  send(message: MailMessage): Promise<{ messageId: string }>;
}

export const MAIL_SENDER = Symbol.for('medro.notification.mail');

/**
 * How long a non-urgent notification waits to be emailed (FR-13.1's digest).
 *
 * Fifteen minutes: long enough that a burst of ten assignments is one email,
 * short enough that the digest still feels like a notification.
 */
export const DIGEST_WINDOW_MINUTES = 15;
