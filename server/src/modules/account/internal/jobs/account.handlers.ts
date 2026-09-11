import { Injectable } from '@nestjs/common';
import { DomainEventType } from '@medro/shared';
import type { EventHandler } from '../../../../shared-kernel/outbox/consumer.js';

/**
 * What the `cg-account` consumer group does (FR-03).
 *
 * Every handler runs inside `EventConsumer`: the tenant scope is already open
 * and the `processed_event` row commits with whatever it writes. What each MUST
 * be is safe to run twice — delivery is at-least-once (ADR-03).
 */
@Injectable()
export class AccountEventHandlers {
  handlers(): Record<string, EventHandler> {
    return {
      [DomainEventType.LeadConverted]: this.onLeadConverted,
      [DomainEventType.ActivityLogged]: this.onActivityLogged,
    };
  }

  /**
   * Marks the account a conversion produced as active (FR-02.13 → FR-03.3).
   *
   * The account itself was created *synchronously* inside the conversion
   * transaction — it has to be, because FR-02.13 promises three linked records
   * when the button returns. What is left for the consumer is the part that can
   * be late: a converted lead is the account's first real activity, and the
   * 360 view's "last activity" should say so rather than staying empty until
   * someone logs a call.
   *
   * Idempotent: setting a timestamp to the event's own time twice is the same
   * as setting it once.
   */
  private readonly onLeadConverted: EventHandler = async (event, tx) => {
    const accountId = event.payload.accountId;
    if (typeof accountId !== 'string') return;

    await tx.client.query(
      `UPDATE account
          SET last_activity_at = greatest(
                coalesce(last_activity_at, to_timestamp(0)), $2::timestamptz)
        WHERE id = $1`,
      [accountId, event.occurredAt],
    );
  };

  /**
   * Keeps `account.last_activity_at` current (FR-03.3, FR-09.2).
   *
   * The account timeline is what an owner looks at to decide whether a customer
   * has gone quiet, and `updated_at` cannot answer it — a bulk re-assignment
   * would touch every row without anyone having spoken to anybody.
   *
   * Idempotent by being monotonic: `greatest` means a redelivered older event
   * cannot move the stamp backwards.
   */
  private readonly onActivityLogged: EventHandler = async (event, tx) => {
    const { relatedType, relatedId, occurredAt } = event.payload as {
      relatedType?: string;
      relatedId?: string;
      occurredAt?: string;
    };

    if (typeof relatedId !== 'string') return;

    if (relatedType === 'account') {
      await tx.client.query(
        `UPDATE account
            SET last_activity_at = greatest(
                  coalesce(last_activity_at, to_timestamp(0)),
                  coalesce($2::timestamptz, now()))
          WHERE id = $1`,
        [relatedId, occurredAt ?? null],
      );
      return;
    }

    // An activity on a contact is an activity on their company: a call with the
    // CFO is exactly what "has this account gone quiet" is asking about.
    if (relatedType === 'contact') {
      await tx.client.query(
        `UPDATE account
            SET last_activity_at = greatest(
                  coalesce(last_activity_at, to_timestamp(0)),
                  coalesce($2::timestamptz, now()))
          WHERE id = (SELECT account_id FROM contact WHERE id = $1)`,
        [relatedId, occurredAt ?? null],
      );
    }
  };
}
