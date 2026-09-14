import { Injectable } from '@nestjs/common';
import { TenantDb } from '../../../../shared-kernel/db/tenant-db.js';
import { ValidationError } from '../../../../shared-kernel/errors/problem.js';
import type { SecurityPrincipal } from '../../../../shared-kernel/security/principal.js';
import { AccessService } from '../../../identity/index.js';
import type { PlanPrice, PlanPricing } from '../../../account/index.js';
import { planPrice, resolveUnitRate, type PriceTier } from '../domain/quote-math.js';

/**
 * The price book (FR-07.1).
 *
 * Products, their prices per currency, and volume tiers, versioned by
 * `effective_from`/`effective_to`. Every price lookup takes a date, because a
 * quote re-rendered next year must show the price it was built with — which is
 * also why a quote line keeps the `price_id` it came from.
 *
 * Implements `account`'s `PlanPricing` port: MedroWorks MRR is now read from
 * these rows instead of the Day 3 constants, and the composition root binds it.
 *
 * **A missing price in the requested currency is an error, never a
 * conversion.** An AED quote for a product with only an INR price is refused
 * with the product named. Converting at today's rate would produce an ugly
 * number the business never published — and the next quote for the same thing
 * would show a different one.
 */
export interface ResolvedLinePrice {
  productId: string;
  priceId: string;
  name: string;
  unit: string | null;
  kind: string | null;
  family: string | null;
  taxable: boolean;
  unitRate: number;
  listRate: number;
  tierApplied: boolean;
  minAmount: number | null;
}

export interface TaxRule {
  id: string;
  name: string;
  country: string;
  ratePct: number;
  split: boolean;
  components: Array<{ name: string; rate: number }>;
}

const GROWTH_PLAN = 'MW-PLAN-GROWTH';
const FOUNDING_PLAN = 'MW-PLAN-FOUNDING';

function today(): string {
  return new Date().toISOString().slice(0, 10);
}

@Injectable()
export class PriceBookService implements PlanPricing {
  constructor(
    private readonly db: TenantDb,
    private readonly access: AccessService,
  ) {}

  /** The browsable price book: every active product with its current prices. */
  async list(
    principal: SecurityPrincipal,
    family?: string | undefined,
  ): Promise<
    Array<{
      id: string;
      code: string | null;
      name: string;
      family: string | null;
      kind: string | null;
      unit: string;
      description: string | null;
      prices: Array<{
        id: string;
        currency: string;
        amount: number;
        minAmount: number | null;
        effectiveFrom: string;
        tiers: PriceTier[];
      }>;
    }>
  > {
    this.access.requirePermission(principal, 'quote.read');

    const result = await this.db.read('priceBook.list', async ({ client }) =>
      client.query<{
        id: string;
        code: string | null;
        name: string;
        family: string | null;
        kind: string | null;
        unit: string;
        description: string | null;
        prices: Array<{
          id: string;
          currency: string;
          amount: string;
          minAmount: string | null;
          effectiveFrom: string;
          tiers: Array<{ minQuantity: string; amount: string }> | null;
        }> | null;
      }>(
        `SELECT p.id, p.code, p.name, p.family, p.kind, p.unit, p.description,
                (SELECT jsonb_agg(jsonb_build_object(
                          'id', pr.id,
                          'currency', pr.currency,
                          'amount', pr.amount::text,
                          'minAmount', pr.min_amount::text,
                          'effectiveFrom', pr.effective_from::text,
                          'tiers', (SELECT jsonb_agg(jsonb_build_object(
                                             'minQuantity', t.min_quantity::text,
                                             'amount', t.amount::text)
                                           ORDER BY t.min_quantity)
                                      FROM price_tier t WHERE t.price_id = pr.id))
                        ORDER BY pr.currency)
                   FROM price pr
                  WHERE pr.product_id = p.id
                    AND pr.effective_from <= current_date
                    AND (pr.effective_to IS NULL OR pr.effective_to > current_date)
                ) AS prices
           FROM product p
          WHERE p.active = true
            AND p.family IS NOT NULL
            AND ($1::text IS NULL OR p.family = $1)
          ORDER BY p.family, p.position, p.name`,
        [family ?? null],
      ),
    );

    return result.rows.map((row) => ({
      id: row.id,
      code: row.code,
      name: row.name,
      family: row.family,
      kind: row.kind,
      unit: row.unit,
      description: row.description,
      prices: (row.prices ?? []).map((price) => ({
        id: price.id,
        currency: price.currency,
        amount: Number(price.amount),
        minAmount: price.minAmount === null ? null : Number(price.minAmount),
        effectiveFrom: price.effectiveFrom,
        tiers: (price.tiers ?? []).map((tier) => ({
          minQuantity: Number(tier.minQuantity),
          amount: Number(tier.amount),
        })),
      })),
    }));
  }

  /** The price a product carries in a currency, on a date, for a quantity. */
  async resolveLine(
    productId: string,
    currency: string,
    quantity: number,
    on: string = today(),
  ): Promise<ResolvedLinePrice> {
    const row = await this.priceRow({ productId }, currency, on);
    if (!row) {
      const named = await this.db.read('priceBook.productName', async ({ client }) =>
        client.query<{ name: string }>(`SELECT name FROM product WHERE id = $1`, [productId]),
      );
      throw new ValidationError([
        {
          field: 'lines',
          code: 'no_price_in_currency',
          detail: `${named.rows[0]?.name ?? 'That product'} has no ${currency} price on ${on}.`,
        },
      ]);
    }

    const resolved = resolveUnitRate(row.amount, quantity, row.tiers);

    return {
      productId: row.productId,
      priceId: row.priceId,
      name: row.name,
      unit: row.unit,
      kind: row.kind,
      family: row.family,
      taxable: row.taxable,
      unitRate: resolved.unitRate,
      listRate: resolved.listRate,
      tierApplied: resolved.tierApplied,
      minAmount: row.minAmount,
    };
  }

  /**
   * MedroWorks MRR from the price book (FR-03.5), for `account`'s port.
   *
   * Fails loudly if the plan rows are missing rather than inventing a number:
   * an MRR written from a guessed price would be wrong in every report built on
   * it, silently.
   */
  async priceFor(input: {
    employeeCount: number;
    foundingPartner: boolean;
    currency?: string;
    on?: string;
  }): Promise<PlanPrice> {
    const currency = input.currency ?? 'INR';
    const on = input.on ?? today();

    const [growth, founding] = await Promise.all([
      this.priceRow({ code: GROWTH_PLAN }, currency, on),
      this.priceRow({ code: FOUNDING_PLAN }, currency, on),
    ]);

    if (!growth || (input.foundingPartner && !founding)) {
      throw new Error(
        `The MedroWorks plan has no ${currency} price on ${on}. Check the price book.`,
      );
    }

    const result = planPrice({
      employeeCount: input.employeeCount,
      foundingPartner: input.foundingPartner,
      standardRate: growth.amount,
      standardTiers: growth.tiers,
      minimum: growth.minAmount ?? 0,
      foundingFlat: founding?.amount ?? 0,
    });

    return {
      ...result,
      priceId: input.foundingPartner ? (founding?.priceId ?? null) : growth.priceId,
    };
  }

  /** The active tax rule for a country, or null where none is collected. */
  async taxRuleFor(country: string): Promise<TaxRule | null> {
    return this.taxRule(`country = $1`, country);
  }

  async taxRuleById(id: string): Promise<TaxRule | null> {
    return this.taxRule(`id = $1`, id);
  }

  private async taxRule(predicate: string, value: string): Promise<TaxRule | null> {
    const result = await this.db.read('priceBook.taxRule', async ({ client }) =>
      client.query<{
        id: string;
        name: string;
        country: string;
        rate_pct: string;
        split: boolean;
        components: Array<{ name: string; rate: number }>;
      }>(
        `SELECT id, name, country, rate_pct::text, split, components
           FROM tax_rule WHERE ${predicate} AND active = true LIMIT 1`,
        [value],
      ),
    );

    const row = result.rows[0];
    return row
      ? {
          id: row.id,
          name: row.name,
          country: row.country,
          ratePct: Number(row.rate_pct),
          split: row.split,
          components: row.components ?? [],
        }
      : null;
  }

  private async priceRow(
    product: { productId?: string; code?: string },
    currency: string,
    on: string,
  ): Promise<{
    productId: string;
    priceId: string;
    name: string;
    unit: string | null;
    kind: string | null;
    family: string | null;
    taxable: boolean;
    amount: number;
    minAmount: number | null;
    tiers: PriceTier[];
  } | null> {
    const result = await this.db.read('priceBook.priceRow', async ({ client }) =>
      client.query<{
        product_id: string;
        price_id: string;
        name: string;
        unit: string | null;
        kind: string | null;
        family: string | null;
        taxable: boolean;
        amount: string;
        min_amount: string | null;
        product_min: string | null;
        tiers: Array<{ minQuantity: string; amount: string }> | null;
      }>(
        `SELECT p.id AS product_id, pr.id AS price_id, p.name, p.unit, p.kind,
                p.family, p.taxable, pr.amount::text, pr.min_amount::text,
                (SELECT jsonb_agg(jsonb_build_object(
                          'minQuantity', t.min_quantity::text, 'amount', t.amount::text))
                   FROM price_tier t WHERE t.price_id = pr.id) AS tiers
           FROM product p
           JOIN price pr ON pr.product_id = p.id
          WHERE ($1::uuid IS NULL OR p.id = $1)
            AND ($2::text IS NULL OR p.code = $2)
            AND p.active = true
            AND pr.currency = $3
            AND pr.effective_from <= $4::date
            AND (pr.effective_to IS NULL OR pr.effective_to > $4::date)
          ORDER BY pr.effective_from DESC
          LIMIT 1`,
        [product.productId ?? null, product.code ?? null, currency, on],
      ),
    );

    const row = result.rows[0];
    if (!row) return null;

    return {
      productId: row.product_id,
      priceId: row.price_id,
      name: row.name,
      unit: row.unit,
      kind: row.kind,
      family: row.family,
      taxable: row.taxable,
      amount: Number(row.amount),
      minAmount: row.min_amount === null ? null : Number(row.min_amount),
      tiers: (row.tiers ?? []).map((tier) => ({
        minQuantity: Number(tier.minQuantity),
        amount: Number(tier.amount),
      })),
    };
  }
}
