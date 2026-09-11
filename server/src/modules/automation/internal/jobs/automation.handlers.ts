import { Injectable } from '@nestjs/common';
import { DomainEventType } from '@medro/shared';
import type { DomainEventEnvelope } from '@medro/shared';
import type { EventHandler } from '../../../../shared-kernel/outbox/consumer.js';
import type { RelatedType } from '../../../activity/index.js';
import {
  AutomationEngine,
  type EvaluationContext,
} from '../service/automation.engine.js';

/**
 * What `cg-automation` does (FR-08, MVP subset).
 *
 * Each domain event maps to one trigger name and one evaluation context. The
 * context is built **entirely from the event payload** — the engine never reads
 * the record a rule is about.
 *
 * That is not purity for its own sake. Reading `lead` here would be the
 * cross-module read ADR-03 forbids, and it would also mean a rule evaluating
 * against the record's state *now* rather than at the moment the event
 * described — which for a redelivered event is a different thing entirely, and
 * the difference is invisible until a rule fires on facts that were not true
 * when it was triggered.
 */
@Injectable()
export class AutomationEventHandlers {
  constructor(private readonly engine: AutomationEngine) {}

  handlers(): Record<string, EventHandler> {
    return {
      [DomainEventType.LeadCreated]: this.handle('lead.created'),
      [DomainEventType.LeadAssigned]: this.handle('lead.assigned'),
      [DomainEventType.LeadStatusChanged]: this.handle('lead.status_changed'),
      [DomainEventType.SlaBreached]: this.handle('lead.sla_breached'),
      [DomainEventType.StageChanged]: this.handle('deal.stage_changed'),
      [DomainEventType.SubscriptionRenewalDue]: this.handle(
        'subscription.renewal_due',
      ),
    };
  }

  private handle(trigger: string): EventHandler {
    return async (event, tx) => {
      await this.engine.run(tx, trigger, event, contextFor(event));
    };
  }
}

/**
 * The facts a rule may be filtered on, taken from the event.
 *
 * A key the event does not carry is absent rather than null-by-default, and the
 * engine treats an unresolved fact as a mismatch — so a filter is never
 * silently permissive. That is the safe direction: a rule that does not fire is
 * a support ticket, and a rule that fires on everything is a hundred leads
 * assigned to the wrong person overnight.
 */
export function contextFor(event: DomainEventEnvelope): EvaluationContext {
  const payload = event.payload;
  const str = (key: string): string | null =>
    typeof payload[key] === 'string' ? (payload[key] as string) : null;

  const leadId = str('leadId');
  const opportunityId = str('opportunityId');
  const accountId = str('accountId');

  const relatedType: RelatedType | null = leadId
    ? 'lead'
    : opportunityId
      ? 'opportunity'
      : accountId
        ? 'account'
        : null;

  const relatedId = leadId ?? opportunityId ?? accountId;

  return {
    relatedType,
    relatedId,
    ownerId: str('ownerId'),
    facts: {
      source_key: str('sourceKey'),
      sub_source_key: str('subSourceKey'),
      business_line: str('businessLine'),
      territory_id: str('territoryId'),
      pipeline_key: str('pipelineKey'),
      stage_key: str('toStageKey') ?? str('stageKey'),
      status: str('status') ?? str('to'),
    },
  };
}
