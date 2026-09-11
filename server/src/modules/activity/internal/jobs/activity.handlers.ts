import { Injectable } from '@nestjs/common';
import { DomainEventType } from '@medro/shared';
import type { DomainEventEnvelope } from '@medro/shared';
import type { EventHandler } from '../../../../shared-kernel/outbox/consumer.js';
import type { RelatedType } from '../../dto/activity.dto.js';
import { ActivityService } from '../service/activity.service.js';

/**
 * The system half of the timeline (FR-05.1).
 *
 * "System-generated entries (stage change, assignment, email sync) appear
 * alongside manual ones and are visually distinct."
 *
 * `cg-activity` subscribes to nearly the whole catalogue and turns each event
 * into one timeline row. The translation is a lookup table rather than a switch
 * with logic in it, because the interesting part is *which record* an event
 * belongs to — and getting that wrong puts a stage change on the wrong deal's
 * page, which is the kind of bug nobody reports and everybody distrusts.
 *
 * **Idempotency comes from the database, not from the handler.**
 * `uq_activity_source_event` is unique on (source_event_id, related_id,
 * occurred_at), and `logInTransaction` inserts with `ON CONFLICT DO NOTHING`.
 * A redelivered event therefore writes nothing and reports success, which is
 * exactly right: the work was already done.
 */
interface SystemEntry {
  readonly relatedType: RelatedType;
  readonly relatedId: string;
  readonly subject: string;
  readonly body?: string | undefined;
}

@Injectable()
export class ActivityEventHandlers {
  constructor(private readonly activities: ActivityService) {}

  handlers(): Record<string, EventHandler> {
    const logged: Record<string, EventHandler> = {};

    for (const type of Object.keys(TIMELINE_EVENTS)) {
      logged[type] = this.writeSystemEntry;
    }

    return logged;
  }

  private readonly writeSystemEntry: EventHandler = async (event, tx) => {
    const describe = TIMELINE_EVENTS[event.type];
    if (!describe) return;

    const entry = describe(event);
    // An event whose payload does not identify a record is not a timeline
    // entry. Returning rather than throwing: a malformed payload should not
    // park the whole group's queue over a cosmetic row.
    if (!entry) return;

    await this.activities.logInTransaction(tx, {
      type: 'system',
      relatedType: entry.relatedType,
      relatedId: entry.relatedId,
      subject: entry.subject,
      body: entry.body ?? null,
      isSystem: true,
      // NULL, deliberately: a system entry is not a human touch, and
      // `user_id IS NULL` is what stops it clearing an SLA timer (FR-02.8).
      userId: null,
      sourceEventId: event.id,
      occurredAt: new Date(event.occurredAt),
      metadata: { eventType: event.type, actorId: event.actorId },
    });
  };
}

/** `payload.<key>` as a string, or null when it is not one. */
function id(event: DomainEventEnvelope, key: string): string | null {
  const value = event.payload[key];
  return typeof value === 'string' ? value : null;
}

function text(event: DomainEventEnvelope, key: string): string {
  const value = event.payload[key];
  return typeof value === 'string' ? value : '';
}

/**
 * Event type → the timeline entry it produces.
 *
 * Deliberately not every event in the catalogue. `LeadScored` fires on every
 * engagement and would bury a lead's timeline in noise nobody reads; `TaskCreated`
 * would double up with the task list. What belongs here is what a human would
 * want to see when they ask "what happened to this record".
 */
const TIMELINE_EVENTS: Record<
  string,
  (event: DomainEventEnvelope) => SystemEntry | null
> = {
  [DomainEventType.LeadAssigned]: (event) => {
    const leadId = id(event, 'leadId');
    if (!leadId) return null;
    return {
      relatedType: 'lead',
      relatedId: leadId,
      subject: 'Lead assigned',
      body: `Assigned to ${text(event, 'ownerId')}${
        event.payload.ruleId ? ` by rule ${text(event, 'ruleId')}` : ''
      }`,
    };
  },

  [DomainEventType.LeadStatusChanged]: (event) => {
    const leadId = id(event, 'leadId');
    if (!leadId) return null;
    return {
      relatedType: 'lead',
      relatedId: leadId,
      subject: `Status changed to ${text(event, 'to') || text(event, 'status')}`,
      body: text(event, 'from') ? `Was ${text(event, 'from')}` : undefined,
    };
  },

  [DomainEventType.SlaBreached]: (event) => {
    const leadId = id(event, 'leadId');
    if (!leadId) return null;
    return {
      relatedType: 'lead',
      relatedId: leadId,
      subject: 'First-response SLA breached',
    };
  },

  [DomainEventType.LeadConverted]: (event) => {
    const leadId = id(event, 'leadId');
    if (!leadId) return null;
    return {
      relatedType: 'lead',
      relatedId: leadId,
      subject: 'Converted to an opportunity',
      body: `Account ${text(event, 'accountId')}, opportunity ${text(event, 'opportunityId')}`,
    };
  },

  [DomainEventType.StageChanged]: (event) => {
    const opportunityId = id(event, 'opportunityId');
    if (!opportunityId) return null;
    return {
      relatedType: 'opportunity',
      relatedId: opportunityId,
      subject: `Moved to ${text(event, 'toStageKey')}`,
    };
  },

  [DomainEventType.OpportunityClosed]: (event) => {
    const opportunityId = id(event, 'opportunityId');
    if (!opportunityId) return null;
    return {
      relatedType: 'opportunity',
      relatedId: opportunityId,
      subject: `Closed ${text(event, 'status')}`,
    };
  },

  [DomainEventType.ConsentChanged]: (event) => {
    const contactId = id(event, 'contactId');
    if (!contactId) return null;
    const granted = event.payload.granted === true;
    return {
      relatedType: 'contact',
      relatedId: contactId,
      subject: `${granted ? 'Consent given' : 'Consent withdrawn'} for ${text(event, 'channel')}`,
      body: `Basis: ${text(event, 'basis')}, source: ${text(event, 'source')}`,
    };
  },

  [DomainEventType.SubscriptionRenewalDue]: (event) => {
    const accountId = id(event, 'accountId');
    if (!accountId) return null;
    return {
      relatedType: 'account',
      relatedId: accountId,
      subject: `Subscription renews on ${text(event, 'renewalDate')}`,
    };
  },
};

export { TIMELINE_EVENTS };
