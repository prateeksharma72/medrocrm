import { Injectable } from '@nestjs/common';
import { DomainEventType } from '@medro/shared';
import type { EventHandler } from '../../../../shared-kernel/outbox/consumer.js';
import { OpportunityService } from '../service/opportunity.service.js';

/**
 * What the `cg-pipeline` consumer group does (FR-04, FR-03.5).
 *
 * Each handler must be safe to run twice — delivery is at-least-once (ADR-03) —
 * and each says below what makes it so.
 */
@Injectable()
export class PipelineEventHandlers {
  constructor(private readonly opportunities: OpportunityService) {}

  handlers(): Record<string, EventHandler> {
    return {
      [DomainEventType.LeadConverted]: this.onLeadConverted,
      [DomainEventType.SubscriptionRenewalDue]: this.onRenewalDue,
      [DomainEventType.ActivityLogged]: this.onActivityLogged,
    };
  }

  /**
   * Copies the qualification snapshot onto the converted deal (FR-02.12).
   *
   * Conversion already writes it synchronously — it has to, because FR-02.12
   * requires the snapshot to exist on the opportunity the moment it is created.
   * This handler is the backstop for the case conversion cannot cover: a lead
   * converted by an older app version, or a payload that arrived without it.
   * `WHERE qualification = '{}'` makes it a no-op otherwise, which is also what
   * makes a redelivery harmless.
   */
  private readonly onLeadConverted: EventHandler = async (event, tx) => {
    const { opportunityId, qualification } = event.payload as {
      opportunityId?: string;
      qualification?: Record<string, unknown>;
    };

    if (typeof opportunityId !== 'string' || !qualification) return;

    await tx.client.query(
      `UPDATE opportunity
          SET qualification = $2, updated_at = now()
        WHERE id = $1 AND qualification = '{}'::jsonb`,
      [opportunityId, JSON.stringify(qualification)],
    );
  };

  /**
   * Opens a renewal opportunity 90 days out (FR-03.5).
   *
   * The account module publishes; this creates. That split is ADR-03: the
   * renewal deal is `pipeline`'s row, and `account` may not write it.
   *
   * **Idempotent by checking for an open deal against the same subscription**,
   * not by relying on the consumer's `processed_event` guard alone. The sweep
   * deliberately re-publishes every day inside the 90-day window — that is what
   * makes a worker outage recoverable — so the same subscription legitimately
   * produces many events, each with its own id, and only this check stops them
   * becoming many deals.
   */
  private readonly onRenewalDue: EventHandler = async (event, tx) => {
    const { subscriptionId, accountId, ownerId, plan, mrr, renewalDate } =
      event.payload as {
        subscriptionId?: string;
        accountId?: string;
        ownerId?: string | null;
        plan?: string;
        mrr?: number;
        renewalDate?: string;
      };

    if (typeof subscriptionId !== 'string' || typeof accountId !== 'string') return;

    const existing = await tx.client.query(
      `SELECT 1 FROM opportunity
        WHERE subscription_id = $1 AND status = 'open' AND deleted_at IS NULL
        LIMIT 1`,
      [subscriptionId],
    );
    if ((existing.rowCount ?? 0) > 0) return;

    const owner =
      ownerId ??
      (
        await tx.client.query<{ owner_id: string | null }>(
          `SELECT owner_id FROM account WHERE id = $1`,
          [accountId],
        )
      ).rows[0]?.owner_id;

    // A renewal with no owner would sit in the Upcoming column with nobody
    // accountable for it, which is the failure FR-03.5 exists to prevent.
    if (!owner) return;

    await this.opportunities.createInTransaction(tx, {
      // Annualised: the renewal decision is about the next term, and a monthly
      // figure in a pipeline of one-off services deals would read as trivial.
      name: `${plan ?? 'MedroWorks'} renewal — ${renewalDate ?? ''}`.trim(),
      accountId,
      pipelineKey: 'renewal',
      ownerId: owner,
      businessLine: 'medroworks',
      amount: (mrr ?? 0) * 12,
      currency: 'INR',
      expectedClose: renewalDate ?? null,
      dealType: 'renewal',
      subscriptionId,
    });
  };

  /**
   * Keeps `last_activity_at` current, which is what FR-04.4's stagnation flag
   * and the Stale Deals list are measured against.
   *
   * Monotonic, so a redelivered older event cannot move the stamp backwards.
   */
  private readonly onActivityLogged: EventHandler = async (event, tx) => {
    const { relatedType, relatedId, occurredAt } = event.payload as {
      relatedType?: string;
      relatedId?: string;
      occurredAt?: string;
    };

    if (relatedType !== 'opportunity' || typeof relatedId !== 'string') return;

    await tx.client.query(
      `UPDATE opportunity
          SET last_activity_at = greatest(
                coalesce(last_activity_at, to_timestamp(0)),
                coalesce($2::timestamptz, now()))
        WHERE id = $1`,
      [relatedId, occurredAt ?? null],
    );
  };
}
