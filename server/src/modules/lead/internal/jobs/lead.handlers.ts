import { Injectable } from '@nestjs/common';
import { DomainEventType } from '@medro/shared';
import type { EventHandler } from '../../../../shared-kernel/outbox/consumer.js';
import { ScoringService } from '../service/scoring.service.js';
import { SlaService } from '../service/sla.service.js';

/**
 * What the `cg-lead` consumer group does with the events it subscribes to.
 *
 * Every handler here runs inside `EventConsumer`, which means two things it
 * does not have to do itself: the tenant scope is already open, and the
 * `processed_event` row commits with whatever it writes. What it MUST do is be
 * safe to run twice — delivery is at-least-once (ADR-03) — so each handler
 * below is written so a redelivery changes nothing.
 */
@Injectable()
export class LeadEventHandlers {
  constructor(
    private readonly scoring: ScoringService,
    private readonly sla: SlaService,
  ) {}

  handlers(): Record<string, EventHandler> {
    return {
      [DomainEventType.LeadCreated]: this.onLeadCreated,
      [DomainEventType.EngagementRecorded]: this.onEngagementRecorded,
      [DomainEventType.ActivityLogged]: this.onActivityLogged,
    };
  }

  /**
   * Scores a new lead (FR-02.9).
   *
   * Evented rather than inline in `create` so the 60-second capture path
   * (FR-02.2) is not waiting on rule evaluation. Idempotent by construction:
   * recomputing produces the same score from the same facts, and the extra
   * history row it would write on a redelivery is prevented by the consumer's
   * `processed_event` guard.
   */
  private readonly onLeadCreated: EventHandler = async (event, tx) => {
    const leadId = event.payload.leadId;
    if (typeof leadId !== 'string') return;

    await this.scoring.recompute(tx, leadId, 'created');
  };

  /**
   * Recomputes on engagement (FR-02.9: "within 5 min of any engagement
   * event").
   *
   * The relay polls at 500 ms and the consumer runs immediately, so this is
   * seconds rather than minutes — the requirement is a ceiling, not a target.
   *
   * The engagement row is written first, then the score recomputed from the
   * full history. Adding points incrementally would double-count on a
   * redelivery and would make a capped rule ("email open +2, cap 10")
   * impossible to evaluate.
   */
  private readonly onEngagementRecorded: EventHandler = async (event, tx) => {
    const { targetType, targetId, kind } = event.payload as {
      targetType?: string;
      targetId?: string;
      kind?: string;
    };

    if (targetType !== 'lead' || typeof targetId !== 'string' || !kind) return;

    await this.scoring.recordEngagement(tx, targetId, kind, event.payload);
    await this.scoring.recompute(tx, targetId, 'engagement');
  };

  /**
   * Clears the SLA timer on first touch (FR-02.8).
   *
   * "Any ActivityLogged by the owner clears the timer." By the OWNER: a
   * system-generated timeline entry, or a note from someone else, is not a
   * first touch and must not stop the clock.
   */
  private readonly onActivityLogged: EventHandler = async (event, tx) => {
    const { relatedType, relatedId, userId } = event.payload as {
      relatedType?: string;
      relatedId?: string;
      userId?: string | null;
    };

    if (relatedType !== 'lead' || typeof relatedId !== 'string') return;
    // A system event has no actor and cannot be a first touch.
    if (!userId) return;

    const owner = await tx.client.query<{ owner_id: string | null }>(
      `SELECT owner_id FROM lead WHERE id = $1`,
      [relatedId],
    );

    if (owner.rows[0]?.owner_id !== userId) return;

    // Idempotent: the UPDATE is guarded on `sla_first_touch_at IS NULL`, so a
    // redelivery finds nothing to do.
    await this.sla.recordFirstTouch(tx, relatedId, new Date(event.occurredAt));
  };
}
