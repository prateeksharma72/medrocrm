import { Injectable } from '@nestjs/common';
import { and, asc, desc, eq, lte } from 'drizzle-orm';
import { AuditWriter } from '../../../../shared-kernel/audit/audit.writer.js';
import { TenantDb } from '../../../../shared-kernel/db/tenant-db.js';
import {
  ConflictError,
  NotFoundError,
  ValidationError,
} from '../../../../shared-kernel/errors/problem.js';
import { newId, type Uuid } from '../../../../shared-kernel/ids/uuidv7.js';
import {
  businessHours,
  currencyRate,
  holiday,
  picklist,
  picklistValue,
} from '../domain/admin.schema.js';

/**
 * Picklists, business hours, holidays and FX rates (FR-16.1).
 *
 * All four are the same shape of thing: reference data an admin edits without a
 * deployment. They share a service because they share that lifecycle, and every
 * mutation here writes an audit entry — FR-16.1's "every configuration change
 * is audited" is not a property you can add later by remembering.
 */
export interface BusinessHoursRow {
  dayOfWeek: number;
  opensAt: string;
  closesAt: string;
}

@Injectable()
export class ConfigurationService {
  constructor(
    private readonly db: TenantDb,
    private readonly audit: AuditWriter,
  ) {}

  // --- branding (FR-07.3) ------------------------------------------------

  /**
   * The letterhead for a line of business, falling back to the tenant-wide row
   * (business_line NULL). Null when neither exists; the renderer has defaults.
   */
  async brandingFor(businessLine: string | null): Promise<{
    legalName: string;
    displayName: string;
    address: string | null;
    taxId: string | null;
    email: string | null;
    phone: string | null;
    website: string | null;
    logoDataUri: string | null;
    primaryColour: string;
    accentColour: string;
    footerNote: string | null;
  } | null> {
    const result = await this.db.read('branding.for', async ({ client }) =>
      client.query<{
        legal_name: string;
        display_name: string;
        address: string | null;
        tax_id: string | null;
        email: string | null;
        phone: string | null;
        website: string | null;
        logo_data_uri: string | null;
        primary_colour: string;
        accent_colour: string;
        footer_note: string | null;
      }>(
        `SELECT legal_name, display_name, address, tax_id, email, phone, website,
                logo_data_uri, primary_colour, accent_colour, footer_note
           FROM branding
          WHERE business_line::text = $1 OR business_line IS NULL
          ORDER BY business_line NULLS LAST
          LIMIT 1`,
        [businessLine],
      ),
    );
    const row = result.rows[0];
    return row
      ? {
          legalName: row.legal_name,
          displayName: row.display_name,
          address: row.address,
          taxId: row.tax_id,
          email: row.email,
          phone: row.phone,
          website: row.website,
          logoDataUri: row.logo_data_uri,
          primaryColour: row.primary_colour,
          accentColour: row.accent_colour,
          footerNote: row.footer_note,
        }
      : null;
  }

  // --- picklists ----------------------------------------------------------

  async listPicklists(): Promise<
    Array<{ id: string; key: string; label: string; isSystem: boolean }>
  > {
    return this.db.read('picklist.list', async ({ db }) =>
      db
        .select({
          id: picklist.id,
          key: picklist.key,
          label: picklist.label,
          isSystem: picklist.isSystem,
        })
        .from(picklist)
        .orderBy(asc(picklist.label)),
    );
  }

  /** The active values of one picklist, in display order. */
  async valuesOf(
    key: string,
  ): Promise<Array<{ id: string; value: string; label: string; position: number }>> {
    return this.db.read('picklist.values', async ({ db }) => {
      const lists = await db
        .select({ id: picklist.id })
        .from(picklist)
        .where(eq(picklist.key, key))
        .limit(1);

      const list = lists[0];
      if (!list) throw new NotFoundError('Picklist', key);

      return db
        .select({
          id: picklistValue.id,
          value: picklistValue.value,
          label: picklistValue.label,
          position: picklistValue.position,
        })
        .from(picklistValue)
        .where(
          and(
            eq(picklistValue.picklistId, list.id),
            eq(picklistValue.active, true),
          ),
        )
        .orderBy(asc(picklistValue.position));
    });
  }

  /**
   * Adds a value to a picklist (FR-16.1: "admin can add sub-sources").
   *
   * Works on system picklists too. Their KEY is fixed because code names it;
   * their values were always meant to be editable, which is the whole reason
   * they are rows rather than a PostgreSQL enum (TAD 3.1).
   */
  async addPicklistValue(
    key: string,
    input: { value: string; label: string; position?: number },
  ): Promise<string> {
    return this.db.transaction('picklist.addValue', async (tx) => {
      const lists = await tx.db
        .select({ id: picklist.id })
        .from(picklist)
        .where(eq(picklist.key, key))
        .limit(1);

      const list = lists[0];
      if (!list) throw new NotFoundError('Picklist', key);

      const existing = await tx.db
        .select({ id: picklistValue.id })
        .from(picklistValue)
        .where(
          and(
            eq(picklistValue.picklistId, list.id),
            eq(picklistValue.value, input.value),
          ),
        )
        .limit(1);

      if (existing[0]) {
        throw new ConflictError(`"${input.value}" is already in ${key}.`);
      }

      const now = new Date();
      const id = newId();

      await tx.db.insert(picklistValue).values({
        id,
        tenantId: tx.context.tenantId,
        picklistId: list.id,
        value: input.value,
        label: input.label,
        position: input.position ?? 100,
        active: true,
        createdAt: now,
        updatedAt: now,
      });

      await this.audit.write(tx, {
        action: 'create',
        objectType: 'picklist_value',
        objectId: id,
        after: { picklist: key, value: input.value, label: input.label },
      });

      return id;
    });
  }

  /**
   * Retires a value. Never deletes: existing records keep it, and the
   * Win/Loss report over a closed quarter must not lose its categories
   * because someone tidied a picker.
   */
  async retirePicklistValue(id: Uuid): Promise<void> {
    await this.db.transaction('picklist.retireValue', async (tx) => {
      const rows = await tx.db
        .select()
        .from(picklistValue)
        .where(eq(picklistValue.id, id))
        .limit(1);

      const value = rows[0];
      if (!value) throw new NotFoundError('Picklist value', id);

      await tx.db
        .update(picklistValue)
        .set({ active: false, updatedAt: new Date() })
        .where(eq(picklistValue.id, id));

      await this.audit.write(tx, {
        action: 'update',
        objectType: 'picklist_value',
        objectId: id,
        before: { active: true, value: value.value },
        after: { active: false },
      });
    });
  }

  // --- business hours -----------------------------------------------------

  /**
   * The working week for a territory (FR-02.8).
   *
   * Returned as local wall-clock times plus the territory's zone; the SLA
   * calculation applies them in the app, never in SQL (TAD 3.1), so a DST
   * change does not move anybody's deadline.
   */
  async businessHoursFor(territoryId: string): Promise<BusinessHoursRow[]> {
    const rows = await this.db.read('businessHours.forTerritory', async ({ db }) =>
      db
        .select({
          dayOfWeek: businessHours.dayOfWeek,
          opensAt: businessHours.opensAt,
          closesAt: businessHours.closesAt,
        })
        .from(businessHours)
        .where(eq(businessHours.territoryId, territoryId))
        .orderBy(asc(businessHours.dayOfWeek)),
    );
    return rows as BusinessHoursRow[];
  }

  /** Replaces a territory's working week in one transaction. */
  async setBusinessHours(
    territoryId: Uuid,
    week: readonly BusinessHoursRow[],
  ): Promise<void> {
    for (const day of week) {
      if (day.dayOfWeek < 1 || day.dayOfWeek > 7) {
        throw new ValidationError([
          {
            field: 'dayOfWeek',
            code: 'invalid_day',
            detail: 'Days are 1 (Monday) to 7 (Sunday).',
          },
        ]);
      }
      if (day.closesAt <= day.opensAt) {
        throw new ValidationError([
          {
            field: 'closesAt',
            code: 'invalid_hours',
            detail: `Closing time must be after opening time on day ${day.dayOfWeek}.`,
          },
        ]);
      }
    }

    await this.db.transaction('businessHours.set', async (tx) => {
      const before = await tx.db
        .select({
          dayOfWeek: businessHours.dayOfWeek,
          opensAt: businessHours.opensAt,
          closesAt: businessHours.closesAt,
        })
        .from(businessHours)
        .where(eq(businessHours.territoryId, territoryId));

      await tx.db
        .delete(businessHours)
        .where(eq(businessHours.territoryId, territoryId));

      const now = new Date();
      for (const day of week) {
        await tx.db.insert(businessHours).values({
          id: newId(),
          tenantId: tx.context.tenantId,
          territoryId,
          dayOfWeek: day.dayOfWeek,
          opensAt: day.opensAt,
          closesAt: day.closesAt,
          createdAt: now,
          updatedAt: now,
        });
      }

      await this.audit.write(tx, {
        action: 'update',
        objectType: 'business_hours',
        objectId: territoryId,
        before: { week: before },
        after: { week },
      });
    });
  }

  async addHoliday(
    territoryId: Uuid,
    onDate: string,
    name: string,
  ): Promise<string> {
    return this.db.transaction('holiday.add', async (tx) => {
      const id = newId();
      await tx.db.insert(holiday).values({
        id,
        tenantId: tx.context.tenantId,
        territoryId,
        onDate,
        name,
        createdAt: new Date(),
      });

      await this.audit.write(tx, {
        action: 'create',
        objectType: 'holiday',
        objectId: id,
        after: { territoryId, onDate, name },
      });

      return id;
    });
  }

  // --- currency -----------------------------------------------------------

  /**
   * The rate to use for a conversion on a given date (FR-04.2).
   *
   * The most recent rate effective on or before the date — not the newest rate
   * outright. An opportunity closed in March must convert at March's rate
   * however many times it is re-read, which is why `amount_base` is snapshotted
   * on write and this is only ever the source for that snapshot.
   */
  async rateFor(currency: string, on: string): Promise<number> {
    if (currency === 'INR') return 1;

    const rows = await this.db.read('currency.rateFor', async ({ db }) =>
      db
        .select({ rate: currencyRate.rateToInr })
        .from(currencyRate)
        .where(
          and(
            eq(currencyRate.currency, currency),
            lte(currencyRate.effectiveFrom, on),
          ),
        )
        .orderBy(desc(currencyRate.effectiveFrom))
        .limit(1),
    );

    const row = rows[0];
    if (!row) {
      // Refusing is correct. Falling back to 1.0 would silently record an AED
      // deal as though it were INR, understating the pipeline by 24×.
      throw new ValidationError([
        {
          field: 'currency',
          code: 'no_rate',
          detail: `No exchange rate for ${currency} effective on ${on}.`,
        },
      ]);
    }

    return Number(row.rate);
  }

  async listRates(): Promise<
    Array<{ currency: string; rateToInr: string; effectiveFrom: string }>
  > {
    return this.db.read('currency.list', async ({ db }) =>
      db
        .select({
          currency: currencyRate.currency,
          rateToInr: currencyRate.rateToInr,
          effectiveFrom: currencyRate.effectiveFrom,
        })
        .from(currencyRate)
        .orderBy(asc(currencyRate.currency), desc(currencyRate.effectiveFrom)),
    );
  }

  async setRate(
    currency: string,
    rateToInr: number,
    effectiveFrom: string,
  ): Promise<string> {
    if (rateToInr <= 0) {
      throw new ValidationError([
        { field: 'rateToInr', code: 'invalid_rate', detail: 'A rate must be positive.' },
      ]);
    }

    return this.db.transaction('currency.setRate', async (tx) => {
      const id = newId();
      await tx.db.insert(currencyRate).values({
        id,
        tenantId: tx.context.tenantId,
        currency,
        rateToInr: String(rateToInr),
        effectiveFrom,
        createdAt: new Date(),
        createdBy: tx.context.userId,
      });

      await this.audit.write(tx, {
        action: 'create',
        objectType: 'currency_rate',
        objectId: id,
        after: { currency, rateToInr, effectiveFrom },
      });

      return id;
    });
  }
}
