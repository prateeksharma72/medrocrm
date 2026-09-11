import {
  boolean,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  smallint,
  text,
  timestamp,
  uniqueIndex,
  uuid,
  customType,
} from 'drizzle-orm/pg-core';

/**
 * Account and contact tables (FR-03.1, FR-03.2), minimal.
 *
 * Mirrors `db/migrations/account/V202609110910__account_core.sql`. Only the
 * subset FR-02.13's conversion needs exists today; FR-03 extends it.
 */
const citext = customType<{ data: string }>({ dataType: () => 'citext' });

export const account = pgTable(
  'account',
  {
    id: uuid('id').primaryKey(),
    tenantId: uuid('tenant_id').notNull(),
    ownerId: uuid('owner_id'),
    ownerTeamId: uuid('owner_team_id'),
    territoryId: uuid('territory_id'),

    name: text('name').notNull(),
    legalName: text('legal_name'),
    industry: text('industry'),
    employeeCount: integer('employee_count'),
    hqCountry: text('hq_country'),
    taxId: text('tax_id'),
    /** prospect | customer | partner | vendor | competitor (FR-03.1). */
    type: text('type').notNull(),
    parentAccountId: uuid('parent_account_id'),
    healthScore: smallint('health_score'),
    caseStudyConsent: boolean('case_study_consent'),

    customFields: jsonb('custom_fields').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull(),
    createdBy: uuid('created_by'),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull(),
    updatedBy: uuid('updated_by'),
    deletedAt: timestamp('deleted_at', { withTimezone: true }),
  },
  (table) => [index('idx_account_owner').on(table.tenantId, table.ownerId)],
);

export const accountDomain = pgTable(
  'account_domain',
  {
    accountId: uuid('account_id').notNull(),
    tenantId: uuid('tenant_id').notNull(),
    domain: text('domain').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.accountId, table.domain] }),
    // Unique per tenant: two accounts for one domain is the duplicate FR-03.1
    // exists to prevent, and the key conversion attaches by (FR-02.13).
    uniqueIndex('uq_account_domain').on(table.tenantId, table.domain),
  ],
);

export const contact = pgTable(
  'contact',
  {
    id: uuid('id').primaryKey(),
    tenantId: uuid('tenant_id').notNull(),
    accountId: uuid('account_id').notNull(),
    ownerId: uuid('owner_id'),
    ownerTeamId: uuid('owner_team_id'),

    firstName: text('first_name').notNull(),
    lastName: text('last_name'),
    title: text('title'),
    buyingRole: text('buying_role'),
    linkedinUrl: text('linkedin_url'),
    timezone: text('timezone'),
    preferredChannel: text('preferred_channel'),

    consentEmail: boolean('consent_email').notNull().default(false),
    consentWhatsapp: boolean('consent_whatsapp').notNull().default(false),
    consentCall: boolean('consent_call').notNull().default(true),
    unsubscribedAt: timestamp('unsubscribed_at', { withTimezone: true }),

    customFields: jsonb('custom_fields').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull(),
    createdBy: uuid('created_by'),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull(),
    updatedBy: uuid('updated_by'),
    deletedAt: timestamp('deleted_at', { withTimezone: true }),
  },
  (table) => [index('idx_contact_account').on(table.tenantId, table.accountId)],
);

export const contactEmail = pgTable(
  'contact_email',
  {
    contactId: uuid('contact_id').notNull(),
    tenantId: uuid('tenant_id').notNull(),
    email: citext('email').notNull(),
    isPrimary: boolean('is_primary').notNull().default(false),
  },
  (table) => [primaryKey({ columns: [table.contactId, table.email] })],
);

export const contactPhone = pgTable(
  'contact_phone',
  {
    contactId: uuid('contact_id').notNull(),
    tenantId: uuid('tenant_id').notNull(),
    e164: text('e164').notNull(),
    isPrimary: boolean('is_primary').notNull().default(false),
  },
  (table) => [primaryKey({ columns: [table.contactId, table.e164] })],
);
