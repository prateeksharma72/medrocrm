import { Injectable } from '@nestjs/common';
import { TenantDb, type TenantTransaction } from '../../../../shared-kernel/db/tenant-db.js';
import { newId, type Uuid } from '../../../../shared-kernel/ids/uuidv7.js';
import {
  addBusinessMinutes,
  businessMinutesBetween,
  type BusinessCalendar,
} from '../../../../shared-kernel/time/business-hours.js';

/**
 * SLA timers (FR-02.8).
 *
 * "First-touch SLA per source (inbound 2 business hours, trial sign-up 1
 * business hour, outbound none) with escalation to manager on breach; business
 * hours per territory (IST, GST). Lead created 09:00 IST with 2 h SLA shows
 * countdown; at 11:01 IST with no logged activity, status shows Breached."
 *
 * Three things this service is careful about:
 *
 * **Business hours, not wall-clock.** A lead arriving at 17:30 with a 2 h SLA
 * is due at 10:30 tomorrow, not 19:30 tonight. `addBusinessMinutes` walks the
 * territory's working windows.
 *
 * **The 50% warning is half the *working* time**, not half the elapsed time.
 * Halving wall-clock on an overnight SLA fires the warning at 3 a.m., which is
 * a notification nobody can act on.
 *
 * **The row is the durable record; the job is the trigger** (CLAUDE.md). Both
 * are written, so a Redis flush loses the jobs and the scheduler rebuilds them
 * from `sla_timer`. A timer that existed only as a BullMQ job would silently
 * stop existing.
 */
export interface SlaPlan {
  readonly policyId: string;
  readonly dueAt: Date;
  readonly warnAt: Date;
}

interface PolicyRow {
  id: string;
  source_id: string | null;
  business_line: string | null;
  first_touch_minutes: number | null;
}

@Injectable()
export class SlaService {
  constructor(private readonly db: TenantDb) {}

  /**
   * The policy for a lead, or null when none applies.
   *
   * First match by position wins, so the trial-specific policy is found before
   * the general inbound one. A sub-source matches a policy on its parent, for
   * the same reason assignment rules do: a sub-source added tomorrow must not
   * silently lose its SLA.
   */
  async policyFor(candidate: {
    sourceId: string;
    subSourceId: string | null;
    businessLine: string;
  }): Promise<PolicyRow | null> {
    const result = await this.db.read('sla.policyFor', async ({ client }) =>
      client.query<PolicyRow>(
        `SELECT p.id, p.source_id, p.business_line, p.first_touch_minutes
           FROM sla_policy p
          WHERE p.active = true
            AND (p.business_line IS NULL OR p.business_line = $3::business_line)
            AND (
              p.source_id IS NULL
              OR p.source_id = $1
              OR p.source_id = $2
              -- The policy may name the PARENT of the lead's sub-source.
              OR p.source_id = (SELECT parent_id FROM lead_source WHERE id = $1)
            )
          ORDER BY p.position ASC
          LIMIT 1`,
        [candidate.sourceId, candidate.subSourceId, candidate.businessLine],
      ),
    );

    return result.rows[0] ?? null;
  }

  /**
   * The working calendar for a territory, assembled from the admin module's
   * tables.
   *
   * Read with raw SQL rather than by importing admin's Drizzle schema, which
   * the boundary rule forbids. Holidays are limited to a forward window: an
   * SLA is hours away, so loading a decade of holidays would be waste.
   */
  async calendarFor(territoryId: string | null): Promise<BusinessCalendar> {
    if (!territoryId) return ALWAYS_OPEN;

    const result = await this.db.read('sla.calendar', async ({ client }) => {
      const territory = await client.query<{ timezone: string }>(
        `SELECT timezone FROM territory WHERE id = $1`,
        [territoryId],
      );

      const week = await client.query<{
        day_of_week: number;
        opens_at: string;
        closes_at: string;
      }>(
        `SELECT day_of_week, opens_at::text, closes_at::text
           FROM business_hours
          WHERE territory_id = $1
          ORDER BY day_of_week`,
        [territoryId],
      );

      const holidays = await client.query<{ on_date: string }>(
        `SELECT to_char(on_date, 'YYYY-MM-DD') AS on_date
           FROM holiday
          WHERE territory_id = $1
            AND on_date BETWEEN current_date - 1 AND current_date + 120`,
        [territoryId],
      );

      return { territory, week, holidays };
    });

    const timezone = result.territory.rows[0]?.timezone;
    // A territory with no configured hours is treated as always open rather
    // than never open. Never-open would make every deadline unreachable and
    // `addBusinessMinutes` would throw on a lead create — a configuration gap
    // must not stop leads being captured (FR-02.2).
    if (!timezone || result.week.rows.length === 0) return ALWAYS_OPEN;

    return {
      timezone,
      week: result.week.rows.map((row) => ({
        dayOfWeek: row.day_of_week,
        opensAt: row.opens_at,
        closesAt: row.closes_at,
      })),
      holidays: result.holidays.rows.map((row) => row.on_date),
    };
  }

  /** When this lead's first touch is due, and when to warn. */
  async plan(
    candidate: {
      sourceId: string;
      subSourceId: string | null;
      businessLine: string;
      territoryId: string | null;
    },
    from: Date,
  ): Promise<SlaPlan | null> {
    const policy = await this.policyFor(candidate);
    // Outbound has no policy and that is deliberate, not a gap: the FRD says
    // the sequence cadence governs there (Appendix B).
    if (!policy?.first_touch_minutes) return null;

    const calendar = await this.calendarFor(candidate.territoryId);
    const minutes = policy.first_touch_minutes;

    return {
      policyId: policy.id,
      dueAt: addBusinessMinutes(from, minutes, calendar),
      warnAt: addBusinessMinutes(from, Math.floor(minutes / 2), calendar),
    };
  }

  /**
   * Writes the timer rows in the caller's transaction.
   *
   * The BullMQ jobs are scheduled by the caller after the commit — scheduling
   * before it would let a job fire for a lead whose creation rolled back.
   */
  async recordTimers(
    tx: TenantTransaction,
    leadId: string,
    plan: SlaPlan,
  ): Promise<{ warningTimerId: Uuid; breachTimerId: Uuid }> {
    const warningTimerId = newId();
    const breachTimerId = newId();

    await tx.client.query(
      `INSERT INTO sla_timer (id, tenant_id, lead_id, kind, fire_at)
       VALUES ($1, $3, $4, 'warning', $5), ($2, $3, $4, 'breach', $6)
       ON CONFLICT (lead_id, kind) DO UPDATE
         SET fire_at = EXCLUDED.fire_at, fired_at = NULL, cancelled_at = NULL`,
      [
        warningTimerId,
        breachTimerId,
        tx.context.tenantId,
        leadId,
        plan.warnAt,
        plan.dueAt,
      ],
    );

    return { warningTimerId, breachTimerId };
  }

  /**
   * First touch: cancels the live timers and stamps the lead (FR-02.8).
   *
   * "Any ActivityLogged by the owner clears the timer." Idempotent — the
   * outbox redelivers, and a second activity must not reopen a cleared timer.
   */
  async recordFirstTouch(
    tx: TenantTransaction,
    leadId: string,
    at: Date,
  ): Promise<boolean> {
    const updated = await tx.client.query(
      `UPDATE lead
          SET sla_first_touch_at = $2, updated_at = now()
        WHERE id = $1 AND sla_first_touch_at IS NULL
        RETURNING id`,
      [leadId, at],
    );

    if (updated.rowCount === 0) return false;

    await tx.client.query(
      `UPDATE sla_timer
          SET cancelled_at = now()
        WHERE lead_id = $1 AND fired_at IS NULL AND cancelled_at IS NULL`,
      [leadId],
    );

    return true;
  }

  /**
   * Marks a breach. Returns false when the lead was already touched — the job
   * and the first touch can race, and the touch wins.
   */
  async recordBreach(tx: TenantTransaction, leadId: string): Promise<boolean> {
    const result = await tx.client.query(
      `UPDATE lead
          SET sla_breached_at = now(), updated_at = now()
        WHERE id = $1
          AND sla_first_touch_at IS NULL
          AND sla_breached_at IS NULL
        RETURNING id`,
      [leadId],
    );
    return (result.rowCount ?? 0) > 0;
  }

  /**
   * Timers that are due and have not fired, for the scheduler's catch-up
   * (FR-08.3: "missed runs are caught up after downtime without duplicating
   * actions"). The `fired_at` stamp is what makes the replay safe.
   */
  async dueTimers(limit = 200): Promise<
    Array<{ id: string; leadId: string; kind: string; tenantId: string }>
  > {
    // Inside the CURRENT tenant scope, not across tenants.
    //
    // This used to be an `unsafeCrossTenant` read, and it returned nothing
    // every single time: `sla_timer` is FORCE RLS on `app.tenant_id`, and
    // outside a scope that policy evaluates to NULL — so `crm_app` sees zero
    // rows with no error. No SLA breach has ever fired in this system. The
    // sweep now opens a scope per tenant (see `TenantDirectory`) and this reads
    // through the same RLS path a request does.
    const result = await this.db.read('sla.dueTimers', async ({ client }) =>
      client.query<{
        id: string;
        lead_id: string;
        kind: string;
        tenant_id: string;
      }>(
        `SELECT id, lead_id, kind, tenant_id
           FROM sla_timer
          WHERE fired_at IS NULL AND cancelled_at IS NULL AND fire_at <= now()
          ORDER BY fire_at ASC
          LIMIT $1`,
        [limit],
      ),
    );

    return result.rows.map((row) => ({
      id: row.id,
      leadId: row.lead_id,
      kind: row.kind,
      tenantId: row.tenant_id,
    }));
  }

  async markFired(tx: TenantTransaction, timerId: string): Promise<boolean> {
    const result = await tx.client.query(
      `UPDATE sla_timer SET fired_at = now()
        WHERE id = $1 AND fired_at IS NULL AND cancelled_at IS NULL
        RETURNING id`,
      [timerId],
    );
    return (result.rowCount ?? 0) > 0;
  }

  /** Working minutes elapsed, for the countdown the UI renders. */
  async elapsedBusinessMinutes(
    from: Date,
    to: Date,
    territoryId: string | null,
  ): Promise<number> {
    return businessMinutesBetween(from, to, await this.calendarFor(territoryId));
  }
}

/**
 * The fallback when a territory has no configured hours.
 *
 * Seven days, midnight to midnight: an SLA still exists and still breaches, it
 * just does not pause overnight. Choosing "always open" over "never open" means
 * a configuration gap produces a deadline that is too tight rather than one
 * that never arrives — visible, and the safer direction to be wrong in.
 */
const ALWAYS_OPEN: BusinessCalendar = {
  timezone: 'UTC',
  week: [1, 2, 3, 4, 5, 6, 7].map((dayOfWeek) => ({
    dayOfWeek,
    opensAt: '00:00:00',
    closesAt: '23:59:59',
  })),
  holidays: [],
};
