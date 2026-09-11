import {
  boolean,
  date,
  index,
  integer,
  jsonb,
  numeric,
  pgTable,
  smallint,
  text,
  time,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';

/**
 * Admin configuration tables (FR-12.4, FR-16.1).
 *
 * Mirrors `db/migrations/admin/V202609101500__admin_configuration.sql`, which
 * is the DDL of record. Private to this module.
 */

export const customFieldDefinition = pgTable(
  'custom_field_definition',
  {
    id: uuid('id').primaryKey(),
    tenantId: uuid('tenant_id').notNull(),
    objectType: text('object_type').notNull(),
    /** Appears in the API as `cf.<key>`. */
    key: text('key').notNull(),
    label: text('label').notNull(),
    fieldType: text('field_type').notNull(),
    required: boolean('required').notNull().default(false),
    config: jsonb('config').notNull().default({}),
    helpText: text('help_text'),
    position: integer('position').notNull().default(0),
    active: boolean('active').notNull().default(true),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull(),
    createdBy: uuid('created_by'),
    updatedBy: uuid('updated_by'),
    deletedAt: timestamp('deleted_at', { withTimezone: true }),
  },
  (table) => [
    uniqueIndex('uq_custom_field_key').on(
      table.tenantId,
      table.objectType,
      table.key,
    ),
    index('idx_custom_field_object').on(table.tenantId, table.objectType),
  ],
);

export const picklist = pgTable(
  'picklist',
  {
    id: uuid('id').primaryKey(),
    tenantId: uuid('tenant_id').notNull(),
    key: text('key').notNull(),
    label: text('label').notNull(),
    /** A system picklist's key is referenced in code and cannot be renamed. */
    isSystem: boolean('is_system').notNull().default(false),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull(),
  },
  (table) => [uniqueIndex('uq_picklist_key').on(table.tenantId, table.key)],
);

export const picklistValue = pgTable(
  'picklist_value',
  {
    id: uuid('id').primaryKey(),
    tenantId: uuid('tenant_id').notNull(),
    picklistId: uuid('picklist_id').notNull(),
    value: text('value').notNull(),
    label: text('label').notNull(),
    position: integer('position').notNull().default(0),
    /** Retired values stay for history and disappear from the picker. */
    active: boolean('active').notNull().default(true),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull(),
  },
  (table) => [
    uniqueIndex('uq_picklist_value').on(
      table.tenantId,
      table.picklistId,
      table.value,
    ),
  ],
);

export const businessHours = pgTable(
  'business_hours',
  {
    id: uuid('id').primaryKey(),
    tenantId: uuid('tenant_id').notNull(),
    territoryId: uuid('territory_id').notNull(),
    /** ISO-8601: 1 = Monday … 7 = Sunday. */
    dayOfWeek: smallint('day_of_week').notNull(),
    opensAt: time('opens_at').notNull(),
    closesAt: time('closes_at').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull(),
  },
  (table) => [
    uniqueIndex('uq_business_hours').on(
      table.tenantId,
      table.territoryId,
      table.dayOfWeek,
    ),
  ],
);

export const holiday = pgTable(
  'holiday',
  {
    id: uuid('id').primaryKey(),
    tenantId: uuid('tenant_id').notNull(),
    territoryId: uuid('territory_id').notNull(),
    onDate: date('on_date').notNull(),
    name: text('name').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull(),
  },
  (table) => [
    uniqueIndex('uq_holiday').on(table.tenantId, table.territoryId, table.onDate),
  ],
);

export const currencyRate = pgTable(
  'currency_rate',
  {
    id: uuid('id').primaryKey(),
    tenantId: uuid('tenant_id').notNull(),
    currency: text('currency').notNull(),
    /** Units of INR per one unit of `currency`. INR is always 1. */
    rateToInr: numeric('rate_to_inr', { precision: 18, scale: 6 }).notNull(),
    effectiveFrom: date('effective_from').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull(),
    createdBy: uuid('created_by'),
  },
  (table) => [
    uniqueIndex('uq_currency_rate').on(
      table.tenantId,
      table.currency,
      table.effectiveFrom,
    ),
  ],
);

export const featureFlag = pgTable(
  'feature_flag',
  {
    id: uuid('id').primaryKey(),
    tenantId: uuid('tenant_id').notNull(),
    key: text('key').notNull(),
    description: text('description').notNull().default(''),
    enabled: boolean('enabled').notNull().default(false),
    roleKeys: text('role_keys').array().notNull(),
    userIds: uuid('user_ids').array().notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull(),
  },
  (table) => [uniqueIndex('uq_feature_flag_key').on(table.tenantId, table.key)],
);
