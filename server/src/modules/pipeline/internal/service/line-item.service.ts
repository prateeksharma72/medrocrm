import { Injectable } from '@nestjs/common';
import { AuditWriter } from '../../../../shared-kernel/audit/audit.writer.js';
import { TenantDb, type TenantTransaction } from '../../../../shared-kernel/db/tenant-db.js';
import { NotFoundError } from '../../../../shared-kernel/errors/problem.js';
import { newId, type Uuid } from '../../../../shared-kernel/ids/uuidv7.js';
import type { SecurityPrincipal } from '../../../../shared-kernel/security/principal.js';
import { AccessService } from '../../../identity/index.js';
import { OpportunityService } from './opportunity.service.js';

/**
 * Line items (FR-04.8).
 *
 * "When line items exist, the opportunity amount is derived from them and
 * manual editing of the amount is disabled."
 *
 * The derivation happens here, in the same transaction as the line item write,
 * and sets `amount_locked` — the flag is what `OpportunityService.update` reads
 * to refuse a manual amount, so the two halves of the rule cannot drift apart.
 * Removing the last line item unlocks it again and leaves the amount where the
 * items put it: zeroing it would discard a figure the user can see, and
 * reverting to some earlier manual value would mean remembering one.
 */
export interface LineItemInput {
  readonly productId?: string | null | undefined;
  readonly description: string;
  readonly quantity: number;
  readonly unitRate: number;
  readonly discountPct?: number | undefined;
  readonly position?: number | undefined;
}

export interface LineItemRow {
  id: string;
  productId: string | null;
  description: string;
  quantity: string;
  unitRate: string;
  discountPct: string;
  lineTotal: string;
  position: number;
}

@Injectable()
export class LineItemService {
  constructor(
    private readonly db: TenantDb,
    private readonly audit: AuditWriter,
    private readonly access: AccessService,
    private readonly opportunities: OpportunityService,
  ) {}

  async list(
    principal: SecurityPrincipal,
    opportunityId: string,
  ): Promise<{ items: LineItemRow[]; total: string }> {
    await this.opportunities.get(principal, opportunityId);

    const result = await this.db.read('lineItem.list', async ({ client }) =>
      client.query<LineItemRow & Record<string, unknown>>(
        `SELECT id, product_id AS "productId", description,
                quantity::text AS quantity, unit_rate::text AS "unitRate",
                discount_pct::text AS "discountPct",
                line_total::text AS "lineTotal", position
           FROM opportunity_line_item
          WHERE opportunity_id = $1
          ORDER BY position, created_at`,
        [opportunityId],
      ),
    );

    const total = result.rows
      .reduce((sum, row) => sum + Number(row.lineTotal), 0)
      .toFixed(2);

    return { items: result.rows, total };
  }

  async add(
    principal: SecurityPrincipal,
    opportunityId: string,
    input: LineItemInput,
  ): Promise<{ id: Uuid; amount: string }> {
    this.access.requirePermission(principal, 'deal.write');
    const deal = await this.opportunities.get(principal, opportunityId);
    if (!deal) throw new NotFoundError('Opportunity', opportunityId);

    return this.db.transaction('lineItem.add', async (tx) => {
      const id = newId();
      const discount = input.discountPct ?? 0;
      const lineTotal = input.quantity * input.unitRate * (1 - discount / 100);

      await tx.client.query(
        `INSERT INTO opportunity_line_item
           (id, tenant_id, opportunity_id, product_id, description, quantity,
            unit_rate, discount_pct, line_total, position, created_at,
            created_by, updated_at, updated_by)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, now(), $11, now(), $11)`,
        [
          id,
          tx.context.tenantId,
          opportunityId,
          input.productId ?? null,
          input.description,
          input.quantity,
          input.unitRate,
          discount,
          lineTotal.toFixed(2),
          input.position ?? 0,
          principal.userId,
        ],
      );

      const amount = await this.rederiveAmount(tx, opportunityId, principal.userId);

      await this.audit.write(tx, {
        action: 'create',
        objectType: 'opportunity_line_item',
        objectId: id,
        after: { opportunityId, description: input.description, lineTotal },
      });

      return { id, amount };
    });
  }

  async remove(
    principal: SecurityPrincipal,
    opportunityId: string,
    lineItemId: string,
  ): Promise<{ amount: string; locked: boolean }> {
    this.access.requirePermission(principal, 'deal.write');
    await this.opportunities.get(principal, opportunityId);

    return this.db.transaction('lineItem.remove', async (tx) => {
      const deleted = await tx.client.query(
        `DELETE FROM opportunity_line_item
          WHERE id = $1 AND opportunity_id = $2`,
        [lineItemId, opportunityId],
      );
      if (deleted.rowCount === 0) {
        throw new NotFoundError('Line item', lineItemId);
      }

      const amount = await this.rederiveAmount(tx, opportunityId, principal.userId);

      const remaining = await tx.client.query<{ count: string }>(
        `SELECT count(*)::text AS count FROM opportunity_line_item
          WHERE opportunity_id = $1`,
        [opportunityId],
      );

      await this.audit.write(tx, {
        action: 'delete',
        objectType: 'opportunity_line_item',
        objectId: lineItemId,
        before: { opportunityId },
      });

      return { amount, locked: Number(remaining.rows[0]?.count ?? '0') > 0 };
    });
  }

  /**
   * Recomputes `amount`, `amount_base` and the lock flag from the line items.
   *
   * The FX rate is re-read rather than reused, because a line item added months
   * after the deal was created should be converted at today's rate — the
   * snapshot's purpose is to stop a CLOSED figure moving, not to freeze a deal
   * that is still being built.
   */
  private async rederiveAmount(
    tx: TenantTransaction,
    opportunityId: string,
    userId: string,
  ): Promise<string> {
    const totals = await tx.client.query<{ total: string; items: string }>(
      `SELECT coalesce(sum(line_total), 0)::text AS total,
              count(*)::text AS items
         FROM opportunity_line_item WHERE opportunity_id = $1`,
      [opportunityId],
    );

    const total = Number(totals.rows[0]?.total ?? '0');
    const hasItems = Number(totals.rows[0]?.items ?? '0') > 0;

    const currencyRow = await tx.client.query<{ currency: string }>(
      `SELECT currency FROM opportunity WHERE id = $1`,
      [opportunityId],
    );
    const currency = currencyRow.rows[0]?.currency ?? 'INR';
    const { rate, rateDate } = await this.opportunities.rateFor(tx, currency);

    await tx.client.query(
      `UPDATE opportunity
          SET amount = $2,
              amount_base = $3,
              fx_rate = $4,
              fx_rate_date = $5,
              amount_locked = $6,
              updated_at = now(),
              updated_by = $7
        WHERE id = $1`,
      [
        opportunityId,
        total.toFixed(2),
        (total * rate).toFixed(2),
        rate,
        rateDate,
        hasItems,
        userId,
      ],
    );

    return total.toFixed(2);
  }
}
