import { DomainEventType } from '@medro/shared';
import {
  consumerGroup,
  SubscriptionRegistry,
} from '../shared-kernel/outbox/subscription-registry.js';

/**
 * The fan-out map (ADR-03).
 *
 * This is the one place the whole system's event routing is visible, and it
 * lives in the composition root rather than in the modules because a module
 * declaring who listens to *it* would invert the dependency we are protecting.
 * A module declares what it consumes; this file assembles those declarations.
 *
 * Groups are mostly one-per-module, with two deliberate exceptions:
 *
 *   `audit` and `notification` are separate groups rather than being folded
 *   into the modules that trigger them, so a slow Slack call or a mail
 *   provider timeout cannot delay an audit write — and so a notification
 *   failure retries on its own without replaying unrelated work.
 *
 * Adding a subscriber is a line here plus a handler in the module. Producers
 * never change.
 */
export function buildSubscriptionRegistry(): SubscriptionRegistry {
  const registry = new SubscriptionRegistry();

  // lead — FR-02. Reacts to engagement so scoring stays current, and to
  // product events so a MedroWorks trial becomes a lead.
  registry.register({
    group: consumerGroup('lead'),
    eventTypes: [
      // Its own LeadCreated, because scoring runs off the event rather than
      // inline in create — the 60-second capture path (FR-02.2) must not wait
      // on rule evaluation. A module subscribing to itself is unusual but
      // correct here: the work is genuinely asynchronous.
      DomainEventType.LeadCreated,
      // Engagement drives the engagement score bucket (FR-02.9).
      DomainEventType.EngagementRecorded,
      // An owner activity is the SLA first touch that clears the timer
      // (FR-02.8).
      DomainEventType.ActivityLogged,
      DomainEventType.ProductEventReceived,
      DomainEventType.WhatsAppReceived,
      DomainEventType.EmailReceived,
    ],
  });

  // account — FR-03. A converted lead becomes an account and contact, and any
  // logged activity keeps the account's "last activity" honest (FR-03.3).
  registry.register({
    group: consumerGroup('account'),
    eventTypes: [
      DomainEventType.LeadConverted,
      DomainEventType.ActivityLogged,
      DomainEventType.ProductEventReceived,
    ],
  });

  // pipeline — FR-04, FR-09.4/9.5.
  registry.register({
    group: consumerGroup('pipeline'),
    eventTypes: [
      DomainEventType.LeadConverted,
      DomainEventType.QuoteSent,
      DomainEventType.SignatureCompleted,
      DomainEventType.SubscriptionRenewalDue,
      // FR-04.4: the stagnation flag is measured from the last activity, so a
      // deal that was talked about today must stop counting as stale.
      DomainEventType.ActivityLogged,
    ],
  });

  // activity — FR-05. Writes the system entries that make the timeline
  // complete, so it listens to nearly everything.
  //
  // Deliberately NOT its own ActivityLogged: an activity that produced a
  // timeline entry about itself would be a loop, and the entry already exists.
  registry.register({
    group: consumerGroup('activity'),
    eventTypes: [
      DomainEventType.LeadAssigned,
      DomainEventType.LeadStatusChanged,
      DomainEventType.LeadConverted,
      DomainEventType.SlaBreached,
      DomainEventType.StageChanged,
      DomainEventType.OpportunityClosed,
      DomainEventType.ConsentChanged,
      DomainEventType.SubscriptionRenewalDue,
      DomainEventType.EmailSent,
      DomainEventType.EmailReceived,
      DomainEventType.WhatsAppReceived,
      DomainEventType.QuoteSent,
      DomainEventType.SignatureCompleted,
    ],
  });

  // comms — FR-06. Sequence auto-exit on stage change or consent withdrawal.
  registry.register({
    group: consumerGroup('comms'),
    eventTypes: [
      DomainEventType.ContactCreated,
      DomainEventType.StageChanged,
      DomainEventType.ConsentChanged,
    ],
  });

  // quote — FR-07.
  registry.register({
    group: consumerGroup('quote'),
    // QuoteSent renders the PDF in the worker (ADR-10), off the request path.
    eventTypes: [DomainEventType.OpportunityCreated, DomainEventType.QuoteSent],
  });

  // automation — FR-08, MVP subset.
  //
  // Narrowed from "the whole catalogue" to the six events the typed triggers
  // actually map to. The visual builder is cut (CLAUDE.md), so a rule cannot
  // trigger on an arbitrary event — and subscribing to events no rule can
  // respond to would queue work for every group member to discard.
  registry.register({
    group: consumerGroup('automation'),
    eventTypes: [
      DomainEventType.LeadCreated,
      DomainEventType.LeadAssigned,
      DomainEventType.LeadStatusChanged,
      DomainEventType.SlaBreached,
      DomainEventType.StageChanged,
      DomainEventType.SubscriptionRenewalDue,
    ],
  });

  // reporting — FR-09. Closed events and the rollups they invalidate.
  registry.register({
    group: consumerGroup('reporting'),
    eventTypes: [
      DomainEventType.OpportunityClosed,
      DomainEventType.StageChanged,
      DomainEventType.LeadConverted,
      DomainEventType.SlaBreached,
    ],
  });

  // integration — FR-10. Outbound webhooks: any event a customer subscribed to.
  registry.register({
    group: consumerGroup('integration'),
    eventTypes: Object.values(DomainEventType),
  });

  // ai — FR-11. Summaries and risk scoring, all behind feature flags (FR-11.7).
  registry.register({
    group: consumerGroup('ai'),
    eventTypes: [
      DomainEventType.ActivityLogged,
      DomainEventType.StageChanged,
      DomainEventType.LeadCreated,
    ],
  });

  // audit — FR-14. Its own group so an audit write is never queued behind a
  // notification. Append-only, and the last thing that should ever be dropped.
  registry.register({
    group: consumerGroup('audit'),
    eventTypes: Object.values(DomainEventType),
  });

  // notification — FR-13. Separate from the modules that trigger it because
  // Slack and email are slow and flaky, and their retries must not replay
  // anyone else's work.
  registry.register({
    group: consumerGroup('notification'),
    eventTypes: [
      DomainEventType.LeadAssigned,
      DomainEventType.LeadUnassignedAtCap,
      DomainEventType.SlaBreached,
      DomainEventType.LeadConverted,
      DomainEventType.OpportunityClosed,
      DomainEventType.SubscriptionRenewalDue,
      // @mentions ride on ActivityLogged: `activity` decides who was mentioned,
      // `notification` decides what that means, and neither needs a new name in
      // the catalogue to say so (FR-05.3, FR-13.1).
      DomainEventType.ActivityLogged,
      // Task assignment and task reminders — the same event, told apart by a
      // `reminder` flag, because a user may well want one and not the other.
      DomainEventType.TaskCreated,
      DomainEventType.QuoteApproved,
      // FR-07.4: the approver is told a quote is waiting, and the requester is
      // told the outcome either way.
      DomainEventType.QuoteRejected,
      DomainEventType.QuoteSubmittedForApproval,
      DomainEventType.ConnectionUnhealthy,
      DomainEventType.ActionFailed,
      DomainEventType.ImportCompleted,
    ],
  });

  return registry.seal();
}
