import { Inject, Injectable, Optional } from '@nestjs/common';
import { PLAN_PRICING, type PlanPricing } from '../../dto/plan-pricing.contract.js';
import { DomainEventType } from '@medro/shared';
import { AuditWriter } from '../../../../shared-kernel/audit/audit.writer.js';
import type { TenantTransaction } from '../../../../shared-kernel/db/tenant-db.js';
import { TenantDb } from '../../../../shared-kernel/db/tenant-db.js';
import { ConflictError, NotFoundError, ValidationError } from '../../../../shared-kernel/errors/problem.js';
import { newId, type Uuid } from '../../../../shared-kernel/ids/uuidv7.js';
import { publish } from '../../../../shared-kernel/outbox/publish.js';
import type { SecurityPrincipal } from '../../../../shared-kernel/security/principal.js';
import { AccessService } from '../../../identity/index.js';
import {
  computeMrr,
  defaultRenewalDate,
  RENEWAL_LEAD_DAYS,
  type MrrBreakdown,
} from '../domain/pricing.js';

/**
 * MedroWorks subscriptions (FR-03.5).
 *
 * "Subscription panel on account: plan, employee count, MRR, start date,
 * renewal date, tenant ID, status. MRR computed from plan and employee count.
 * Renewal pipeline entry created 90 days prior."
 *
 * Two decisions worth stating:
 *
 * **MRR is stored, with its inputs.** It could be derived on every read, but
 * FR-03.5 makes it a reported figure and FR-09.2 aggregates it — so a price
 * change must not silently restate last quarter. The row keeps `mrr` and the
 * `rate_per_employee` that produced it, exactly as an opportunity keeps its
 * `fx_rate`.
 *
 * **The renewal sweep publishes; it does not create.** The renewal opportunity
 * belongs to `pipeline`, and creating it here would be the cross-module write
 * ADR-03 forbids. `SubscriptionRenewalDue` is the seam, and `pipeline`'s
 * consumer decides — including whether a renewal deal is already open.
 */
export interface CreateSubscriptionInput {
  readonly accountId: string;
  readonly plan: string;
  readonly employeeCount: number;
  readonly foundingPartner?: boolean | undefined;
  readonly tenantRef?: string | null | undefined;
  readonly startDate: string;
  readonly renewalDate?: string | null | undefined;
  readonly ownerId?: string | null | undefined;
  readonly status?: string | undefined;
}

export interface SubscriptionRow {
  id: string;
  accountId: string;
  plan: string;
  employeeCount: number;
  mrr: string;
  currency: string;
  ratePerEmployee: string | null;
  foundingPartner: boolean;
  tenantRef: string | null;
  startDate: string;
  renewalDate: string;
  status: string;
  ownerId: string | null;
}

/**
 * `chk_subscription_dates` says a renewal must be after the start. Checked here
 * too, because reaching the constraint turns a typo into a 500 — the caller
 * deserves the field name and a sentence instead (NFR-04).
 */
function assertRenewalAfterStart(startDate: string, renewalDate: string): void {
  if (renewalDate > startDate) return;
  throw new ValidationError([
    {
      field: 'renewalDate',
      code: 'renewal_not_after_start',
      detail: `The renewal date must be after the start date (${startDate}).`,
    },
  ]);
}

@Injectable()
export class SubscriptionService {
  constructor(
    private readonly db: TenantDb,
    private readonly audit: AuditWriter,
    private readonly access: AccessService,
    @Optional()
    @Inject(PLAN_PRICING)
    private readonly planPricing?: PlanPricing,
  ) {}

  /** The MRR a set of inputs would produce, without writing anything. */
  async quote(employeeCount: number, foundingPartner = false): Promise<MrrBreakdown> {
    return this.priceFor(employeeCount, foundingPartner);
  }

  /**
   * MRR from the price book (FR-07.1), through the `PLAN_PRICING` port.
   *
   * The Day 3 constants remain only as the fallback for a harness that builds
   * `account` without `quote`. The composition root always binds the port, so
   * a price change in the table is what production uses — which is the point
   * of moving the numbers out of code.
   */
  private async priceFor(
    employeeCount: number,
    foundingPartner: boolean,
  ): Promise<MrrBreakdown> {
    if (!this.planPricing) return computeMrr(employeeCount, foundingPartner);

    const price = await this.planPricing.priceFor({ employeeCount, foundingPartner });
    return {
      mrr: price.mrr,
      ratePerEmployee: price.ratePerEmployee,
      basis: price.basis,
    };
  }

  async create(
    principal: SecurityPrincipal,
    input: CreateSubscriptionInput,
  ): Promise<{ subscriptionId: Uuid; mrr: number; basis: string }> {
    this.access.requirePermission(principal, 'account.write');

    const pricing = await this.priceFor(
      input.employeeCount,
      input.foundingPartner ?? false,
    );
    const renewalDate = input.renewalDate ?? defaultRenewalDate(input.startDate);
    assertRenewalAfterStart(input.startDate, renewalDate);

    return this.db.transaction('subscription.create', async (tx) => {
      const existing = await tx.client.query(
        `SELECT 1 FROM subscription
          WHERE account_id = $1 AND deleted_at IS NULL
            AND status IN ('trial', 'active')`,
        [input.accountId],
      );
      if ((existing.rowCount ?? 0) > 0) {
        // A second live subscription is not a thing FR-03.5 describes: an
        // upsell is an opportunity against the existing one, and letting two
        // exist would double every MRR report.
        throw new ConflictError(
          'This account already has a live subscription. Record an expansion opportunity instead.',
        );
      }

      const subscriptionId = newId();

      await tx.client.query(
        `INSERT INTO subscription
           (id, tenant_id, account_id, owner_id, plan, employee_count, tenant_ref,
            mrr, currency, rate_per_employee, founding_partner, start_date,
            renewal_date, status, created_at, created_by, updated_at, updated_by)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 'INR', $9, $10, $11, $12, $13,
                 now(), $14, now(), $14)`,
        [
          subscriptionId,
          tx.context.tenantId,
          input.accountId,
          input.ownerId ?? principal.userId,
          input.plan,
          input.employeeCount,
          input.tenantRef ?? null,
          pricing.mrr,
          pricing.ratePerEmployee,
          input.foundingPartner ?? false,
          input.startDate,
          renewalDate,
          input.status ?? 'active',
          principal.userId,
        ],
      );

      // An account with a live subscription is a customer, whatever it was
      // before. Leaving it a 'prospect' would drop it out of every customer
      // report and out of the renewal motion (FR-03.1).
      await tx.client.query(
        `UPDATE account SET type = 'customer', updated_at = now(), updated_by = $2
          WHERE id = $1 AND type = 'prospect'`,
        [input.accountId, principal.userId],
      );

      await this.audit.write(tx, {
        action: 'create',
        objectType: 'subscription',
        objectId: subscriptionId,
        after: {
          accountId: input.accountId,
          plan: input.plan,
          employeeCount: input.employeeCount,
          mrr: pricing.mrr,
          basis: pricing.basis,
          renewalDate,
        },
      });

      return { subscriptionId, mrr: pricing.mrr, basis: pricing.basis };
    });
  }

  /**
   * Updates a subscription, recomputing MRR when an input to it changes.
   *
   * Recomputed rather than left alone: FR-03.5 defines MRR as a function of
   * plan and headcount, so a headcount change that left MRR stale would make
   * the panel disagree with itself.
   */
  async update(
    principal: SecurityPrincipal,
    subscriptionId: string,
    patch: {
      plan?: string | undefined;
      employeeCount?: number | undefined;
      foundingPartner?: boolean | undefined;
      renewalDate?: string | undefined;
      status?: string | undefined;
      ownerId?: string | null | undefined;
    },
  ): Promise<{ mrr: number }> {
    this.access.requirePermission(principal, 'account.write');

    const before = await this.byId(subscriptionId);
    if (!before) throw new NotFoundError('Subscription', subscriptionId);

    if (patch.renewalDate) assertRenewalAfterStart(before.startDate, patch.renewalDate);

    const employeeCount = patch.employeeCount ?? before.employeeCount;
    const foundingPartner = patch.foundingPartner ?? before.foundingPartner;
    const pricing = await this.priceFor(employeeCount, foundingPartner);

    await this.db.transaction('subscription.update', async (tx) => {
      await tx.client.query(
        `UPDATE subscription
            SET plan = coalesce($2, plan),
                employee_count = $3,
                founding_partner = $4,
                mrr = $5,
                rate_per_employee = $6,
                renewal_date = coalesce($7::date, renewal_date),
                status = coalesce($8, status),
                owner_id = coalesce($9, owner_id),
                updated_at = now(),
                updated_by = $10
          WHERE id = $1`,
        [
          subscriptionId,
          patch.plan ?? null,
          employeeCount,
          foundingPartner,
          pricing.mrr,
          pricing.ratePerEmployee,
          patch.renewalDate ?? null,
          patch.status ?? null,
          patch.ownerId ?? null,
          principal.userId,
        ],
      );

      await this.audit.writeDiff(tx, {
        objectType: 'subscription',
        objectId: subscriptionId,
        before: before as unknown as Record<string, unknown>,
        after: { ...before, ...patch, mrr: String(pricing.mrr) } as Record<
          string,
          unknown
        >,
      });
    });

    return { mrr: pricing.mrr };
  }

  async byId(subscriptionId: string): Promise<SubscriptionRow | null> {
    const result = await this.db.read('subscription.byId', async ({ client }) =>
      client.query<SubscriptionRow & Record<string, unknown>>(
        `SELECT id, account_id AS "accountId", plan,
                employee_count AS "employeeCount", mrr::text AS mrr, currency,
                rate_per_employee::text AS "ratePerEmployee",
                founding_partner AS "foundingPartner", tenant_ref AS "tenantRef",
                start_date::text AS "startDate", renewal_date::text AS "renewalDate",
                status, owner_id AS "ownerId"
           FROM subscription WHERE id = $1 AND deleted_at IS NULL`,
        [subscriptionId],
      ),
    );
    return result.rows[0] ?? null;
  }

  /** The live subscription on an account, for the 360 panel (FR-03.3). */
  async forAccount(accountId: string): Promise<SubscriptionRow | null> {
    const result = await this.db.read('subscription.forAccount', async ({ client }) =>
      client.query<SubscriptionRow & Record<string, unknown>>(
        `SELECT id, account_id AS "accountId", plan,
                employee_count AS "employeeCount", mrr::text AS mrr, currency,
                rate_per_employee::text AS "ratePerEmployee",
                founding_partner AS "foundingPartner", tenant_ref AS "tenantRef",
                start_date::text AS "startDate", renewal_date::text AS "renewalDate",
                status, owner_id AS "ownerId"
           FROM subscription
          WHERE account_id = $1 AND deleted_at IS NULL
          ORDER BY (status IN ('trial','active')) DESC, renewal_date DESC
          LIMIT 1`,
        [accountId],
      ),
    );
    return result.rows[0] ?? null;
  }

  /**
   * The daily renewal sweep (FR-03.5).
   *
   * Publishes `SubscriptionRenewalDue` for every live subscription renewing in
   * exactly `RENEWAL_LEAD_DAYS`, and returns how many. Run inside the caller's
   * transaction so the events commit with nothing else half-done.
   *
   * `<=` rather than `=` on the date, with the consumer deduplicating: a worker
   * that was down for two days would otherwise skip those renewals entirely,
   * and a missed renewal is the exact failure FR-03.5 exists to prevent. The
   * consumer's "skip if a renewal deal is already open" check is what makes the
   * repetition harmless.
   */
  async publishDueRenewals(tx: TenantTransaction): Promise<number> {
    const due = await tx.client.query<{
      id: string;
      account_id: string;
      owner_id: string | null;
      plan: string;
      mrr: string;
      renewal_date: string;
    }>(
      `SELECT id, account_id, owner_id, plan, mrr::text AS mrr,
              renewal_date::text AS renewal_date
         FROM subscription
        WHERE deleted_at IS NULL
          AND status IN ('trial', 'active')
          AND renewal_date <= current_date + ($1 || ' days')::interval
          AND renewal_date >= current_date
        ORDER BY renewal_date`,
      [RENEWAL_LEAD_DAYS],
    );

    for (const row of due.rows) {
      await publish(tx, {
        type: DomainEventType.SubscriptionRenewalDue,
        aggregateType: 'subscription',
        aggregateId: row.id as Uuid,
        payload: {
          subscriptionId: row.id,
          accountId: row.account_id,
          ownerId: row.owner_id,
          plan: row.plan,
          mrr: Number(row.mrr),
          renewalDate: row.renewal_date,
        },
      });
    }

    return due.rows.length;
  }

  /** FR-03.6 engagements, the services counterpart of the subscription panel. */
  async engagementsFor(accountId: string): Promise<
    Array<{
      id: string;
      name: string;
      status: string;
      startDate: string | null;
      endDate: string | null;
      value: string | null;
      caseStudyConsent: boolean;
    }>
  > {
    const result = await this.db.read('engagement.forAccount', async ({ client }) =>
      client.query<{
        id: string;
        name: string;
        status: string;
        start_date: string | null;
        end_date: string | null;
        value: string | null;
        case_study_consent: boolean;
      }>(
        `SELECT id, name, status, start_date::text, end_date::text,
                value::text, case_study_consent
           FROM engagement
          WHERE account_id = $1 AND deleted_at IS NULL
          ORDER BY coalesce(start_date, '1970-01-01') DESC`,
        [accountId],
      ),
    );

    return result.rows.map((row) => ({
      id: row.id,
      name: row.name,
      status: row.status,
      startDate: row.start_date,
      endDate: row.end_date,
      value: row.value,
      caseStudyConsent: row.case_study_consent,
    }));
  }

  async createEngagement(
    principal: SecurityPrincipal,
    input: {
      accountId: string;
      name: string;
      opportunityId?: string | null | undefined;
      startDate?: string | null | undefined;
      endDate?: string | null | undefined;
      value?: number | null | undefined;
      currency?: string | undefined;
      caseStudyConsent?: boolean | undefined;
      ownerId?: string | null | undefined;
    },
  ): Promise<{ engagementId: Uuid }> {
    this.access.requirePermission(principal, 'account.write');

    return this.db.transaction('engagement.create', async (tx) => {
      const engagementId = newId();
      await tx.client.query(
        `INSERT INTO engagement
           (id, tenant_id, account_id, owner_id, opportunity_id, name, status,
            start_date, end_date, value, currency, case_study_consent,
            created_at, created_by, updated_at, updated_by)
         VALUES ($1, $2, $3, $4, $5, $6, 'active', $7, $8, $9, $10, $11,
                 now(), $12, now(), $12)`,
        [
          engagementId,
          tx.context.tenantId,
          input.accountId,
          input.ownerId ?? principal.userId,
          input.opportunityId ?? null,
          input.name,
          input.startDate ?? null,
          input.endDate ?? null,
          input.value ?? null,
          input.currency ?? 'INR',
          input.caseStudyConsent ?? false,
          principal.userId,
        ],
      );

      await this.audit.write(tx, {
        action: 'create',
        objectType: 'engagement',
        objectId: engagementId,
        after: { accountId: input.accountId, name: input.name },
      });

      return { engagementId };
    });
  }
}
