import { Injectable } from '@nestjs/common';
import { DomainEventType } from '@medro/shared';
import { newId, type Uuid } from '../../../../shared-kernel/ids/uuidv7.js';
import type { EventHandler } from '../../../../shared-kernel/outbox/consumer.js';
import { publish } from '../../../../shared-kernel/outbox/publish.js';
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
      [DomainEventType.QuoteSent]: this.onQuoteSent,
    };
  }

  /**
   * A sent quote becomes the deal's amount, and pulls the deal forward to the
   * proposal stage (FR-07.3).
   *
   * Consumed here rather than written by `quote`, because the opportunity is
   * this module's row (ADR-03).
   *
   * **Out-of-order safe.** `latest_quote_sent_at` only moves forward, so a late
   * redelivery of an older version is a no-op rather than putting the older
   * number back. **Forward-only on stage**: a deal already past the proposal
   * stage — in negotiation, say — is not dragged backwards because a revised
   * quote went out.
   *
   * The stage move is a SYSTEM move, not the user-facing gated one. The gate's
   * exit checklist asks whether a quote was sent; this handler is that fact
   * arriving, so re-asking a human to tick it would be asking them to confirm
   * something the system already knows.
   *
   * On `amount_locked`: a deal with line items has a derived amount (FR-04.8).
   * A sent quote is the more authoritative number — it is what the customer
   * was actually offered — so it wins, and the lock is left in place for the
   * next manual edit.
   */
  private readonly onQuoteSent: EventHandler = async (event, tx) => {
    const { opportunityId, quoteId, totalAmount, totalAmountBase, currency, fxRate, sentAt } =
      event.payload as {
        opportunityId?: string;
        quoteId?: string;
        totalAmount?: number;
        totalAmountBase?: number;
        currency?: string;
        fxRate?: number;
        sentAt?: string;
      };

    if (typeof opportunityId !== 'string' || typeof sentAt !== 'string') return;

    const applied = await tx.client.query<{ pipeline_id: string; stage_id: string; status: string }>(
      `UPDATE opportunity
          SET amount = $2, amount_base = $3, currency = $4, fx_rate = $5,
              latest_quote_id = $6, latest_quote_sent_at = $7::timestamptz,
              updated_at = now()
        WHERE id = $1
          AND (latest_quote_sent_at IS NULL OR latest_quote_sent_at <= $7::timestamptz)
        RETURNING pipeline_id, stage_id, status::text`,
      [
        opportunityId,
        totalAmount ?? 0,
        totalAmountBase ?? 0,
        currency ?? 'INR',
        fxRate ?? 1,
        quoteId ?? null,
        sentAt,
      ],
    );

    const deal = applied.rows[0];
    // Nothing updated: an older quote's event arriving late. Nothing to move.
    if (!deal || deal.status !== 'open') return;

    const stages = await tx.client.query<{
      current_position: number;
      target_id: string | null;
      target_key: string | null;
      target_position: number | null;
      target_probability: number | null;
    }>(
      `SELECT cur.position AS current_position,
              tgt.id AS target_id, tgt.key AS target_key,
              tgt.position AS target_position, tgt.probability AS target_probability
         FROM stage cur
         LEFT JOIN LATERAL (
           SELECT id, key, position, probability FROM stage
            WHERE pipeline_id = $2 AND key IN ('proposal_sent', 'proposal')
              AND deleted_at IS NULL
            ORDER BY position LIMIT 1
         ) tgt ON true
        WHERE cur.id = $1`,
      [deal.stage_id, deal.pipeline_id],
    );

    const row = stages.rows[0];
    if (!row?.target_id || row.target_position === null) return;
    // Forward only.
    if (row.current_position >= row.target_position) return;

    await tx.client.query(
      `UPDATE opportunity
          SET stage_id = $2, stage_entered_at = now(),
              probability = CASE WHEN probability_overridden THEN probability ELSE $3 END,
              updated_at = now()
        WHERE id = $1`,
      [opportunityId, row.target_id, row.target_probability ?? 0],
    );

    await tx.client.query(
      `INSERT INTO opportunity_stage_history
         (id, tenant_id, opportunity_id, from_stage_id, to_stage_id, changed_by)
       VALUES ($1, $2, $3, $4, $5, NULL)`,
      [newId(), tx.context.tenantId, opportunityId, deal.stage_id, row.target_id],
    );

    await publish(tx, {
      type: DomainEventType.StageChanged,
      aggregateType: 'opportunity',
      aggregateId: opportunityId as Uuid,
      payload: {
        opportunityId,
        fromStageId: deal.stage_id,
        toStageId: row.target_id,
        toStageKey: row.target_key,
        status: 'open',
        cause: 'quote_sent',
        quoteId: quoteId ?? null,
      },
    });
  };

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
