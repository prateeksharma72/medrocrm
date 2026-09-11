/**
 * Public surface of the `notification` module — FR-13.1, FR-13.2.
 *
 * Owns: Notification, NotificationPreference.
 * Publishes: nothing. A notification is an effect, not a fact other modules
 *            need to react to.
 * Consumes:  LeadAssigned, SlaBreached, ActivityLogged (for @mentions),
 *            TaskCreated, OpportunityClosed, SubscriptionRenewalDue,
 *            LeadConverted.
 *
 * `NotificationService.createInTransaction` is the one cross-module write path,
 * and it is used by the automation engine's `notify` action. Everything else
 * arrives as an event: a module that wanted to notify someone publishes what
 * happened and this module decides who hears about it, on which channel, and
 * whether it can wait for the digest.
 *
 * Two channels ship — in-app and email. `MailSender` is the ADR-06 port; Slack
 * stays an unimplemented `ChatNotifier` per the MVP scope.
 */
export { NotificationModule } from './internal/notification.module.js';
export { NotificationService } from './internal/service/notification.service.js';
export { NotificationEventHandlers } from './internal/jobs/notification.handlers.js';
export { NotificationJobs } from './internal/jobs/notification.jobs.js';
export {
  NullMailSender,
  SmtpMailAdapter,
} from './internal/adapter/smtp-mail.adapter.js';
export type { SmtpOptions } from './internal/adapter/smtp-mail.adapter.js';

export type {
  CreateNotificationInput,
  NotificationRow,
} from './internal/service/notification.service.js';

export {
  MAIL_SENDER,
  NOTIFICATION_CATALOGUE,
  NOTIFICATION_CHANNELS,
  DIGEST_WINDOW_MINUTES,
  notificationDefinition,
  type MailMessage,
  type MailSender,
  type NotificationChannel,
  type NotificationDefinition,
} from './dto/notification.contract.js';
