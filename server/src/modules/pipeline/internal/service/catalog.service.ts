import { Injectable } from '@nestjs/common';
import { AuditWriter } from '../../../../shared-kernel/audit/audit.writer.js';
import { TenantDb } from '../../../../shared-kernel/db/tenant-db.js';
import { newId, type Uuid } from '../../../../shared-kernel/ids/uuidv7.js';
import type { SecurityPrincipal } from '../../../../shared-kernel/security/principal.js';
import { AccessService } from '../../../identity/index.js';

/**
 * Products and competitors — the two small reference tables FR-04 needs
 * (FR-04.8, FR-04.5).
 *
 * `product` is deliberately thin: a name, a unit and a rate, which is all a
 * line item needs to be picked from a list rather than typed. FR-07's price
 * book — tiers, validity windows, approval thresholds — extends this table on
 * Day 5, and building any of that now would be inventing requirements.
 *
 * `competitor` exists because FR-04.5 requires one on every loss and FR-09.2
 * asks "who do we lose to most" — a question a free-text column cannot answer.
 * The free-text column stays for the write-in case.
 */
@Injectable()
export class CatalogService {
  constructor(
    private readonly db: TenantDb,
    private readonly audit: AuditWriter,
    private readonly access: AccessService,
  ) {}

  async listProducts(): Promise<
    Array<{
      id: string;
      name: string;
      code: string | null;
      unit: string;
      rate: string;
      currency: string;
    }>
  > {
    const result = await this.db.read('catalog.products', async ({ client }) =>
      client.query<{
        id: string;
        name: string;
        code: string | null;
        unit: string;
        rate: string;
        currency: string;
      }>(
        `SELECT id, name, code, unit, rate::text AS rate, currency
           FROM product WHERE active = true ORDER BY name`,
      ),
    );
    return result.rows;
  }

  async createProduct(
    principal: SecurityPrincipal,
    input: {
      name: string;
      code?: string | null | undefined;
      unit?: string | undefined;
      rate: number;
      currency?: string | undefined;
      businessLine?: string | null | undefined;
    },
  ): Promise<{ id: Uuid }> {
    this.access.requirePermission(principal, 'pipeline.configure');

    return this.db.transaction('catalog.createProduct', async (tx) => {
      const id = newId();
      await tx.client.query(
        `INSERT INTO product
           (id, tenant_id, name, code, unit, rate, currency, business_line,
            active, created_at, created_by, updated_at, updated_by)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8::business_line, true,
                 now(), $9, now(), $9)`,
        [
          id,
          tx.context.tenantId,
          input.name,
          input.code ?? null,
          input.unit ?? 'fixed',
          input.rate,
          input.currency ?? 'INR',
          input.businessLine ?? null,
          principal.userId,
        ],
      );

      await this.audit.write(tx, {
        action: 'create',
        objectType: 'product',
        objectId: id,
        after: { name: input.name, rate: input.rate },
      });

      return { id };
    });
  }

  async listCompetitors(): Promise<
    Array<{ id: string; name: string; website: string | null }>
  > {
    const result = await this.db.read('catalog.competitors', async ({ client }) =>
      client.query<{ id: string; name: string; website: string | null }>(
        `SELECT id, name, website FROM competitor
          WHERE active = true ORDER BY name`,
      ),
    );
    return result.rows;
  }

  async createCompetitor(
    principal: SecurityPrincipal,
    input: {
      name: string;
      website?: string | null | undefined;
      notes?: string | null | undefined;
    },
  ): Promise<{ id: Uuid }> {
    this.access.requirePermission(principal, 'pipeline.configure');

    return this.db.transaction('catalog.createCompetitor', async (tx) => {
      const id = newId();
      await tx.client.query(
        `INSERT INTO competitor
           (id, tenant_id, name, website, notes, active, created_at, created_by,
            updated_at, updated_by)
         VALUES ($1, $2, $3, $4, $5, true, now(), $6, now(), $6)
         ON CONFLICT (tenant_id, lower(name)) DO NOTHING`,
        [
          id,
          tx.context.tenantId,
          input.name,
          input.website ?? null,
          input.notes ?? null,
          principal.userId,
        ],
      );

      await this.audit.write(tx, {
        action: 'create',
        objectType: 'competitor',
        objectId: id,
        after: { name: input.name },
      });

      return { id };
    });
  }
}
