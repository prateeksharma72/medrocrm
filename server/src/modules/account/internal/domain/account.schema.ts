import {
  boolean,
  date,
  index,
  integer,
  jsonb,
  numeric,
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
 * The `account` module's tables (FR-03).
 *
 * Mirrors `db/migrations/account/V202609110910__account_core.sql` and
 * `V202609111000__account_full.sql`. Drizzle is the query surface; the
 * migrations remain the source of truth for anything the ORM cannot express —
 * RLS, partial indexes, CHECKs and grants.
 */
const citext = customType<{ data: string }>({ dataType: () => 'citext' });

/** `char(2)[]` — ISO country codes. Drizzle has no array helper for `char`. */
const countryArray = customType<{ data: string[]; driverData: string }>({
  dataType: () => 'char(2)[]',
  toDriver: (value) => `{${value.join(',')}}`,
});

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
    website: text('website'),
    industry: text('industry'),
    employeeCount: integer('employee_count'),
    hqCountry: text('hq_country'),
    operatingCountries: countryArray('operating_countries').notNull(),
    taxId: text('tax_id'),
    /** prospect | customer | partner | vendor | competitor (FR-03.1). */
    type: text('type').notNull(),
    parentAccountId: uuid('parent_account_id'),
    healthScore: smallint('health_score'),
    caseStudyConsent: boolean('case_study_consent'),
    lastActivityAt: timestamp('last_activity_at', { withTimezone: true }),
    territoryChangedAt: timestamp('territory_changed_at', { withTimezone: true }),

    customFields: jsonb('custom_fields').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull(),
    createdBy: uuid('created_by'),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull(),
    updatedBy: uuid('updated_by'),
    deletedAt: timestamp('deleted_at', { withTimezone: true }),
  },
  (table) => [
    index('idx_account_owner').on(table.tenantId, table.ownerId),
    index('idx_account_parent').on(table.tenantId, table.parentAccountId),
  ],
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

export const accountShare = pgTable(
  'account_share',
  {
    id: uuid('id').primaryKey(),
    tenantId: uuid('tenant_id').notNull(),
    accountId: uuid('account_id').notNull(),
    userId: uuid('user_id'),
    teamId: uuid('team_id'),
    access: text('access').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull(),
    createdBy: uuid('created_by'),
  },
  (table) => [index('idx_account_share_lookup').on(table.tenantId, table.accountId)],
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

/**
 * Current consent state per (contact, channel) — FR-03.7, FR-14.3.
 *
 * The change history is `audit_event`, which is append-only and has no UPDATE
 * grant; a second history table here would be evidence we would then have to
 * protect ourselves.
 */
export const contactConsent = pgTable(
  'contact_consent',
  {
    id: uuid('id').primaryKey(),
    tenantId: uuid('tenant_id').notNull(),
    contactId: uuid('contact_id').notNull(),
    channel: text('channel').notNull(),
    granted: boolean('granted').notNull(),
    basis: text('basis').notNull(),
    source: text('source').notNull(),
    note: text('note'),
    occurredAt: timestamp('occurred_at', { withTimezone: true }).notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull(),
    createdBy: uuid('created_by'),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull(),
    updatedBy: uuid('updated_by'),
  },
  (table) => [uniqueIndex('uq_contact_consent').on(table.contactId, table.channel)],
);

export const subscription = pgTable(
  'subscription',
  {
    id: uuid('id').primaryKey(),
    tenantId: uuid('tenant_id').notNull(),
    accountId: uuid('account_id').notNull(),
    ownerId: uuid('owner_id'),

    plan: text('plan').notNull(),
    employeeCount: integer('employee_count').notNull(),
    tenantRef: text('tenant_ref'),

    mrr: numeric('mrr').notNull(),
    currency: text('currency').notNull(),
    ratePerEmployee: numeric('rate_per_employee'),
    foundingPartner: boolean('founding_partner').notNull(),

    startDate: date('start_date').notNull(),
    renewalDate: date('renewal_date').notNull(),
    status: text('status').notNull(),

    customFields: jsonb('custom_fields').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull(),
    createdBy: uuid('created_by'),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull(),
    updatedBy: uuid('updated_by'),
    deletedAt: timestamp('deleted_at', { withTimezone: true }),
  },
  (table) => [
    index('idx_subscription_renewal').on(table.tenantId, table.renewalDate),
    index('idx_subscription_account').on(table.tenantId, table.accountId),
  ],
);

export const engagement = pgTable(
  'engagement',
  {
    id: uuid('id').primaryKey(),
    tenantId: uuid('tenant_id').notNull(),
    accountId: uuid('account_id').notNull(),
    ownerId: uuid('owner_id'),
    opportunityId: uuid('opportunity_id'),

    name: text('name').notNull(),
    status: text('status').notNull(),
    startDate: date('start_date'),
    endDate: date('end_date'),
    value: numeric('value'),
    currency: text('currency').notNull(),
    caseStudyConsent: boolean('case_study_consent').notNull(),

    createdAt: timestamp('created_at', { withTimezone: true }).notNull(),
    createdBy: uuid('created_by'),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull(),
    updatedBy: uuid('updated_by'),
    deletedAt: timestamp('deleted_at', { withTimezone: true }),
  },
  (table) => [index('idx_engagement_account').on(table.tenantId, table.accountId)],
);

/**
 * Who is on a deal, and in what role (FR-03.2, FR-04.9).
 *
 * TAD 3.3 assigns this to `account`: it is a contact question asked of a deal.
 * `pipeline` reads it through this module's public service rather than joining
 * to the table itself (ADR-03).
 */
export const opportunityContactRole = pgTable(
  'opportunity_contact_role',
  {
    id: uuid('id').primaryKey(),
    tenantId: uuid('tenant_id').notNull(),
    opportunityId: uuid('opportunity_id').notNull(),
    contactId: uuid('contact_id').notNull(),
    role: text('role').notNull(),
    isPrimary: boolean('is_primary').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull(),
    createdBy: uuid('created_by'),
  },
  (table) => [
    uniqueIndex('uq_opp_contact_role').on(table.opportunityId, table.contactId),
  ],
);
