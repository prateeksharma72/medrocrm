import { sql } from 'drizzle-orm';
import {
  boolean,
  customType,
  date,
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
} from 'drizzle-orm/pg-core';

/**
 * Lead tables (FR-02), as Drizzle sees them.
 *
 * Mirrors `db/migrations/lead/V202609110900__lead_core.sql`, which is the DDL
 * of record. Private to this module — no other module imports it.
 */

/**
 * `citext`, which Drizzle has no built-in for.
 *
 * Declared rather than modelled as `text` so a comparison in a query is
 * case-insensitive the same way the column is. Treating it as `text` here
 * would make `WHERE email = 'A@b.com'` behave differently in Drizzle than in
 * psql, which is the kind of difference nobody finds until it matters.
 */
const citext = customType<{ data: string }>({
  dataType: () => 'citext',
});

export const leadSource = pgTable(
  'lead_source',
  {
    id: uuid('id').primaryKey(),
    tenantId: uuid('tenant_id').notNull(),
    /** NULL for a top-level source; set for a sub-source (FR-02.3). */
    parentId: uuid('parent_id'),
    key: text('key').notNull(),
    name: text('name').notNull(),
    active: boolean('active').notNull().default(true),
    isSystem: boolean('is_system').notNull().default(false),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull(),
    createdBy: uuid('created_by'),
    updatedBy: uuid('updated_by'),
  },
  (table) => [uniqueIndex('uq_lead_source_key').on(table.tenantId, table.key)],
);

export const lead = pgTable(
  'lead',
  {
    id: uuid('id').primaryKey(),
    tenantId: uuid('tenant_id').notNull(),
    ownerId: uuid('owner_id'),
    /** Denormalised from the owner so the ACL predicate needs no join. */
    ownerTeamId: uuid('owner_team_id'),
    territoryId: uuid('territory_id'),

    firstName: text('first_name'),
    lastName: text('last_name'),
    company: text('company'),
    /** Normalised host, lower-case, no `www.` — the dedupe key (FR-02.4). */
    companyDomain: text('company_domain'),
    website: text('website'),
    linkedinUrl: text('linkedin_url'),

    sourceId: uuid('source_id').notNull(),
    subSourceId: uuid('sub_source_id'),
    campaign: text('campaign'),

    businessLine: text('business_line').notNull(),
    serviceInterest: text('service_interest').array().notNull(),

    status: text('status').notNull(),
    unqualifiedReasonId: uuid('unqualified_reason_id'),
    nurtureUntil: date('nurture_until'),

    score: smallint('score').notNull().default(0),
    scoreIcp: smallint('score_icp').notNull().default(0),
    scoreEngagement: smallint('score_engagement').notNull().default(0),
    scoreBreakdown: jsonb('score_breakdown').notNull(),

    slaPolicyId: uuid('sla_policy_id'),
    slaDueAt: timestamp('sla_due_at', { withTimezone: true }),
    slaFirstTouchAt: timestamp('sla_first_touch_at', { withTimezone: true }),
    slaBreachedAt: timestamp('sla_breached_at', { withTimezone: true }),

    // Qualification (FR-02.12). Four columns, not one JSONB blob, because the
    // Qualified transition checks each independently.
    budget: text('budget'),
    authority: text('authority'),
    need: text('need'),
    timeline: text('timeline'),
    icpChecklist: jsonb('icp_checklist').notNull(),
    painPoints: text('pain_points'),
    currentTool: text('current_tool'),
    techStack: text('tech_stack').array().notNull(),
    decisionDate: date('decision_date'),
    competitor: text('competitor'),

    enrichment: jsonb('enrichment').notNull(),

    convertedAt: timestamp('converted_at', { withTimezone: true }),
    convertedContactId: uuid('converted_contact_id'),
    convertedAccountId: uuid('converted_account_id'),
    convertedOpportunityId: uuid('converted_opportunity_id'),
    /** Set on the losing record of a merge; the id redirects here (FR-02.5). */
    mergedIntoId: uuid('merged_into_id'),

    customFields: jsonb('custom_fields').notNull(),
    /** The provider's original body, kept for the admin error queue (FR-10.1). */
    rawPayload: jsonb('raw_payload'),

    createdAt: timestamp('created_at', { withTimezone: true }).notNull(),
    createdBy: uuid('created_by'),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull(),
    updatedBy: uuid('updated_by'),
    deletedAt: timestamp('deleted_at', { withTimezone: true }),
  },
  (table) => [
    // created_at follows owner_id immediately so the index supplies the
    // default ordering; see the migration for why that matters.
    index('idx_lead_owner')
      .on(table.tenantId, table.ownerId, table.createdAt)
      .where(sql`${table.deletedAt} IS NULL AND ${table.mergedIntoId} IS NULL`),
    index('idx_lead_team')
      .on(table.tenantId, table.ownerTeamId, table.createdAt)
      .where(sql`${table.deletedAt} IS NULL AND ${table.mergedIntoId} IS NULL`),
    index('idx_lead_score')
      .on(table.tenantId, table.score, table.createdAt)
      .where(sql`${table.deletedAt} IS NULL`),
  ],
);

export const leadEmail = pgTable(
  'lead_email',
  {
    leadId: uuid('lead_id').notNull(),
    tenantId: uuid('tenant_id').notNull(),
    email: citext('email').notNull(),
    isPrimary: boolean('is_primary').notNull().default(false),
    valid: boolean('valid').notNull().default(true),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.leadId, table.email] }),
    index('idx_lead_email_lookup').on(table.tenantId, table.email),
  ],
);

export const leadPhone = pgTable(
  'lead_phone',
  {
    leadId: uuid('lead_id').notNull(),
    tenantId: uuid('tenant_id').notNull(),
    /** E.164, normalised before it reaches here (FR-02.4). */
    e164: text('e164').notNull(),
    raw: text('raw'),
    isPrimary: boolean('is_primary').notNull().default(false),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.leadId, table.e164] }),
    index('idx_lead_phone_lookup').on(table.tenantId, table.e164),
  ],
);

export const scoringRule = pgTable(
  'scoring_rule',
  {
    id: uuid('id').primaryKey(),
    tenantId: uuid('tenant_id').notNull(),
    /** icp | engagement — the two Appendix B buckets, each capped at 50. */
    bucket: text('bucket').notNull(),
    key: text('key').notNull(),
    label: text('label').notNull(),
    /** Read by an allow-listed interpreter, never evaluated (ADR-07). */
    condition: jsonb('condition').notNull(),
    points: smallint('points').notNull(),
    /** Per-rule ceiling, e.g. "email open +2 (cap 10)". */
    cap: smallint('cap'),
    position: integer('position').notNull().default(0),
    active: boolean('active').notNull().default(true),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull(),
    createdBy: uuid('created_by'),
    updatedBy: uuid('updated_by'),
  },
  (table) => [uniqueIndex('uq_scoring_rule_key').on(table.tenantId, table.key)],
);

export const leadScoreHistory = pgTable(
  'lead_score_history',
  {
    id: uuid('id').primaryKey(),
    tenantId: uuid('tenant_id').notNull(),
    leadId: uuid('lead_id').notNull(),
    score: smallint('score').notNull(),
    scoreIcp: smallint('score_icp').notNull(),
    scoreEngagement: smallint('score_engagement').notNull(),
    breakdown: jsonb('breakdown').notNull(),
    reason: text('reason').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull(),
  },
  (table) => [
    index('idx_lead_score_history').on(
      table.tenantId,
      table.leadId,
      table.createdAt,
    ),
  ],
);

export const leadEngagement = pgTable(
  'lead_engagement',
  {
    id: uuid('id').primaryKey(),
    tenantId: uuid('tenant_id').notNull(),
    leadId: uuid('lead_id').notNull(),
    kind: text('kind').notNull(),
    occurredAt: timestamp('occurred_at', { withTimezone: true }).notNull(),
    payload: jsonb('payload').notNull(),
  },
  (table) => [
    index('idx_lead_engagement_lead').on(
      table.tenantId,
      table.leadId,
      table.kind,
    ),
  ],
);

export const assignmentRule = pgTable(
  'assignment_rule',
  {
    id: uuid('id').primaryKey(),
    tenantId: uuid('tenant_id').notNull(),
    name: text('name').notNull(),
    position: integer('position').notNull(),
    active: boolean('active').notNull().default(true),
    /** NULL on any match column means "any" (FR-02.7). */
    businessLine: text('business_line'),
    territoryId: uuid('territory_id'),
    sourceId: uuid('source_id'),
    strategy: text('strategy').notNull(),
    targetUserId: uuid('target_user_id'),
    targetTeamId: uuid('target_team_id'),
    /** A rep at or above this many open leads is skipped (FR-02.7). */
    openLeadCap: integer('open_lead_cap'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull(),
    createdBy: uuid('created_by'),
    updatedBy: uuid('updated_by'),
  },
  (table) => [index('idx_assignment_rule_order').on(table.tenantId, table.position)],
);

export const assignmentRuleTarget = pgTable(
  'assignment_rule_target',
  {
    ruleId: uuid('rule_id').notNull(),
    userId: uuid('user_id').notNull(),
    tenantId: uuid('tenant_id').notNull(),
    position: integer('position').notNull().default(0),
  },
  (table) => [primaryKey({ columns: [table.ruleId, table.userId] })],
);

export const slaPolicy = pgTable('sla_policy', {
  id: uuid('id').primaryKey(),
  tenantId: uuid('tenant_id').notNull(),
  name: text('name').notNull(),
  sourceId: uuid('source_id'),
  businessLine: text('business_line'),
  /** NULL means no SLA — outbound, where the sequence cadence governs. */
  firstTouchMinutes: integer('first_touch_minutes'),
  active: boolean('active').notNull().default(true),
  position: integer('position').notNull().default(0),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull(),
});

export const slaTimer = pgTable(
  'sla_timer',
  {
    id: uuid('id').primaryKey(),
    tenantId: uuid('tenant_id').notNull(),
    leadId: uuid('lead_id').notNull(),
    /** warning (50% of working time) | breach (100%). */
    kind: text('kind').notNull(),
    fireAt: timestamp('fire_at', { withTimezone: true }).notNull(),
    firedAt: timestamp('fired_at', { withTimezone: true }),
    cancelledAt: timestamp('cancelled_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull(),
  },
  (table) => [uniqueIndex('uq_sla_timer').on(table.leadId, table.kind)],
);

export const tag = pgTable(
  'tag',
  {
    id: uuid('id').primaryKey(),
    tenantId: uuid('tenant_id').notNull(),
    name: text('name').notNull(),
    colour: text('colour'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull(),
    createdBy: uuid('created_by'),
  },
  (table) => [uniqueIndex('uq_tag_name').on(table.tenantId, table.name)],
);

export const leadTag = pgTable(
  'lead_tag',
  {
    leadId: uuid('lead_id').notNull(),
    tagId: uuid('tag_id').notNull(),
    tenantId: uuid('tenant_id').notNull(),
    addedAt: timestamp('added_at', { withTimezone: true }).notNull(),
    addedBy: uuid('added_by'),
  },
  (table) => [
    primaryKey({ columns: [table.leadId, table.tagId] }),
    index('idx_lead_tag_by_tag').on(table.tenantId, table.tagId),
  ],
);

export const savedView = pgTable(
  'saved_view',
  {
    id: uuid('id').primaryKey(),
    tenantId: uuid('tenant_id').notNull(),
    objectType: text('object_type').notNull(),
    /** NULL for the built-in views every user gets (FR-02.11). */
    userId: uuid('user_id'),
    key: text('key').notNull(),
    name: text('name').notNull(),
    /** The same filter DSL the list endpoint parses (TAD 2.9). */
    filter: text('filter'),
    sort: text('sort'),
    isSystem: boolean('is_system').notNull().default(false),
    position: integer('position').notNull().default(0),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull(),
  },
  (table) => [
    index('idx_saved_view_user').on(
      table.tenantId,
      table.objectType,
      table.userId,
      table.position,
    ),
  ],
);

export const webForm = pgTable(
  'web_form',
  {
    id: uuid('id').primaryKey(),
    tenantId: uuid('tenant_id').notNull(),
    name: text('name').notNull(),
    key: text('key').notNull(),
    /** SHA-256 of the API key; the key itself is never stored. */
    apiKeyHash: text('api_key_hash').notNull(),
    sourceId: uuid('source_id').notNull(),
    subSourceId: uuid('sub_source_id'),
    businessLine: text('business_line').notNull(),
    /** Per-form routing: when set, assignment rules are skipped (FR-02.16). */
    ownerId: uuid('owner_id'),
    honeypotField: text('honeypot_field').notNull(),
    active: boolean('active').notNull().default(true),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull(),
  },
  (table) => [uniqueIndex('uq_web_form_api_key').on(table.apiKeyHash)],
);

export const bulkJob = pgTable(
  'bulk_job',
  {
    id: uuid('id').primaryKey(),
    tenantId: uuid('tenant_id').notNull(),
    objectType: text('object_type').notNull(),
    action: text('action').notNull(),
    status: text('status').notNull(),
    total: integer('total').notNull(),
    succeeded: integer('succeeded').notNull().default(0),
    failed: integer('failed').notNull().default(0),
    /** `[{id, reason}]` — the "partial failures listed" half of FR-02.14. */
    failures: jsonb('failures').notNull(),
    params: jsonb('params').notNull(),
    requestedBy: uuid('requested_by'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull(),
    startedAt: timestamp('started_at', { withTimezone: true }),
    finishedAt: timestamp('finished_at', { withTimezone: true }),
  },
  (table) => [
    index('idx_bulk_job_requester').on(
      table.tenantId,
      table.requestedBy,
      table.createdAt,
    ),
  ],
);

export const customFieldMapping = pgTable('custom_field_mapping', {
  id: uuid('id').primaryKey(),
  tenantId: uuid('tenant_id').notNull(),
  fromObject: text('from_object').notNull(),
  fromKey: text('from_key').notNull(),
  toObject: text('to_object').notNull(),
  toKey: text('to_key').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull(),
});
