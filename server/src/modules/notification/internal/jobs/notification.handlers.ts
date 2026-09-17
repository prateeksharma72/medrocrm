import { Injectable } from '@nestjs/common';
import { DomainEventType } from '@medro/shared';
import type { EventHandler } from '../../../../shared-kernel/outbox/consumer.js';
import { NotificationService } from '../service/notification.service.js';

/**
 * What `cg-notification` does with the events it subscribes to (FR-13.1).
 *
 * A separate consumer group from the modules that trigger it, on purpose
 * (CLAUDE.md): email is slow and flaky, and its retries must not replay
 * anybody else's work.
 *
 * Every handler writes through `NotificationService.createInTransaction`, which
 * is idempotent on `uq_notification_source` — the same event notifying the same
 * user twice is a redelivery, not a second thing that happened.
 */
@Injectable()
export class NotificationEventHandlers {
  constructor(private readonly notifications: NotificationService) {}

  handlers(): Record<string, EventHandler> {
    return {
      [DomainEventType.LeadAssigned]: this.onLeadAssigned,
      [DomainEventType.LeadUnassignedAtCap]: this.onLeadUnassignedAtCap,
      [DomainEventType.SlaBreached]: this.onSlaBreached,
      [DomainEventType.ActivityLogged]: this.onActivityLogged,
      [DomainEventType.TaskCreated]: this.onTaskCreated,
      [DomainEventType.OpportunityClosed]: this.onOpportunityClosed,
      [DomainEventType.SubscriptionRenewalDue]: this.onRenewalDue,
      [DomainEventType.LeadConverted]: this.onLeadConverted,
      [DomainEventType.QuoteSubmittedForApproval]: this.onQuoteSubmitted,
      [DomainEventType.QuoteApproved]: this.onQuoteDecided,
      [DomainEventType.QuoteRejected]: this.onQuoteDecided,
    };
  }

  private readonly onLeadAssigned: EventHandler = async (event, tx) => {
    const { leadId, ownerId, company } = event.payload as {
      leadId?: string;
      ownerId?: string;
      company?: string;
    };
    if (typeof leadId !== 'string' || typeof ownerId !== 'string') return;

    await this.notifications.createInTransaction(tx, {
      userId: ownerId,
      eventType: 'lead.assigned',
      title: `New lead assigned: ${company ?? 'unnamed'}`,
      relatedType: 'lead',
      relatedId: leadId,
      sourceEventId: event.id,
    });
  };

  /**
   * FR-02.7: every rep was at their cap, so the lead is unowned. The managers
   * come on the event — `notification` cannot read identity tables to find them.
   */
  private readonly onLeadUnassignedAtCap: EventHandler = async (event, tx) => {
    const { leadId, company, managerIds } = event.payload as {
      leadId?: string;
      company?: string | null;
      managerIds?: string[];
    };
    if (typeof leadId !== 'string' || !Array.isArray(managerIds)) return;

    for (const userId of managerIds) {
      await this.notifications.createInTransaction(tx, {
        userId,
        eventType: 'lead.unassigned',
        title: `Lead left unassigned — every rep is at their cap: ${company ?? 'unnamed'}`,
        relatedType: 'lead',
        relatedId: leadId,
        sourceEventId: event.id,
      });
    }
  };

  /**
   * FR-13.1: an SLA breach is always immediate.
   *
   * The manager is notified, not the owner. The owner already knows they have
   * not called — telling them again is not an escalation, and FR-02.8 asks for
   * one. `manager_id` comes on the event because `notification` cannot read the
   * identity tables to find one.
   */
  private readonly onSlaBreached: EventHandler = async (event, tx) => {
    const { leadId, ownerId, managerId } = event.payload as {
      leadId?: string;
      ownerId?: string;
      managerId?: string;
    };
    if (typeof leadId !== 'string') return;

    for (const userId of [managerId, ownerId]) {
      if (typeof userId !== 'string') continue;
      await this.notifications.createInTransaction(tx, {
        userId,
        eventType: 'sla.breached',
        title: 'First-response SLA breached',
        body: 'This lead has passed its first-response deadline.',
        relatedType: 'lead',
        relatedId: leadId,
        sourceEventId: event.id,
        urgent: true,
      });
    }
  };

  /**
   * @mentions (FR-05.3, FR-13.1).
   *
   * The mention list rides on `ActivityLogged` rather than arriving as its own
   * event: `activity` decides who was mentioned, `notification` decides what
   * that means, and neither needs a new name in the catalogue to say so.
   */
  private readonly onActivityLogged: EventHandler = async (event, tx) => {
    const mentions = (event.payload as { mentions?: unknown }).mentions;
    const relatedType = event.payload.relatedType;
    const relatedId = event.payload.relatedId;

    if (!Array.isArray(mentions) || mentions.length === 0) return;

    for (const userId of mentions) {
      if (typeof userId !== 'string') continue;
      await this.notifications.createInTransaction(tx, {
        userId,
        eventType: 'mention',
        title: 'You were mentioned in a note',
        relatedType: typeof relatedType === 'string' ? relatedType : null,
        relatedId: typeof relatedId === 'string' ? relatedId : null,
        sourceEventId: event.id,
        urgent: true,
      });
    }
  };

  private readonly onTaskCreated: EventHandler = async (event, tx) => {
    const { taskId, assigneeId, title, reminder } = event.payload as {
      taskId?: string;
      assigneeId?: string;
      title?: string;
      reminder?: boolean;
    };
    if (typeof taskId !== 'string' || typeof assigneeId !== 'string') return;

    await this.notifications.createInTransaction(tx, {
      userId: assigneeId,
      // A reminder and an assignment are different notifications about the same
      // task, and a user may well want one and not the other.
      eventType: reminder ? 'task.due' : 'task.assigned',
      title: reminder ? `Reminder: ${title ?? 'task'}` : `New task: ${title ?? 'task'}`,
      sourceEventId: event.id,
    });
  };

  private readonly onOpportunityClosed: EventHandler = async (event, tx) => {
    const { opportunityId, ownerId, status } = event.payload as {
      opportunityId?: string;
      ownerId?: string;
      status?: string;
    };
    if (typeof opportunityId !== 'string' || typeof ownerId !== 'string') return;

    await this.notifications.createInTransaction(tx, {
      userId: ownerId,
      eventType: status === 'won' ? 'deal.won' : 'deal.lost',
      title: status === 'won' ? 'Deal won' : 'Deal lost',
      relatedType: 'opportunity',
      relatedId: opportunityId,
      sourceEventId: event.id,
    });
  };

  private readonly onRenewalDue: EventHandler = async (event, tx) => {
    const { accountId, ownerId, renewalDate } = event.payload as {
      accountId?: string;
      ownerId?: string;
      renewalDate?: string;
    };
    if (typeof accountId !== 'string' || typeof ownerId !== 'string') return;

    await this.notifications.createInTransaction(tx, {
      userId: ownerId,
      eventType: 'subscription.renewal_due',
      title: `Subscription renews on ${renewalDate ?? 'soon'}`,
      relatedType: 'account',
      relatedId: accountId,
      sourceEventId: event.id,
    });
  };

  private readonly onLeadConverted: EventHandler = async (event, tx) => {
    const { leadId, ownerId } = event.payload as {
      leadId?: string;
      ownerId?: string;
    };
    if (typeof leadId !== 'string' || typeof ownerId !== 'string') return;

    await this.notifications.createInTransaction(tx, {
      userId: ownerId,
      eventType: 'lead.converted',
      title: 'Lead converted',
      relatedType: 'lead',
      relatedId: leadId,
      sourceEventId: event.id,
    });
  };

  /**
   * FR-07.4: every eligible approver hears a quote is waiting. The ids arrive on
   * the event because `notification` cannot read the identity tables.
   *
   * Related to the opportunity, not the quote: `related_type` is the closed set
   * of CRM records the SPA can open, and a quote is opened from its deal.
   */
  private readonly onQuoteSubmitted: EventHandler = async (event, tx) => {
    const { opportunityId, number, version, approverIds } = event.payload as {
      opportunityId?: string;
      number?: string;
      version?: number;
      approverIds?: unknown;
    };
    if (typeof opportunityId !== 'string' || !Array.isArray(approverIds)) return;

    for (const userId of approverIds) {
      if (typeof userId !== 'string') continue;
      await this.notifications.createInTransaction(tx, {
        userId,
        eventType: 'quote.approval_requested',
        title: `Quote ${number ?? ''} v${version ?? 1} needs approval`,
        relatedType: 'opportunity',
        relatedId: opportunityId,
        sourceEventId: event.id,
      });
    }
  };

  /** FR-07.4: the requester hears the decision, with the comment when rejected. */
  private readonly onQuoteDecided: EventHandler = async (event, tx) => {
    const { opportunityId, number, version, requesterId, comment } = event.payload as {
      opportunityId?: string;
      number?: string;
      version?: number;
      requesterId?: string;
      comment?: string | null;
    };
    if (typeof opportunityId !== 'string' || typeof requesterId !== 'string') return;

    const approved = event.type === DomainEventType.QuoteApproved;
    await this.notifications.createInTransaction(tx, {
      userId: requesterId,
      eventType: approved ? 'quote.approved' : 'quote.rejected',
      title: `Quote ${number ?? ''} v${version ?? 1} ${approved ? 'approved' : 'rejected'}`,
      body: comment ?? null,
      relatedType: 'opportunity',
      relatedId: opportunityId,
      sourceEventId: event.id,
    });
  };
}
