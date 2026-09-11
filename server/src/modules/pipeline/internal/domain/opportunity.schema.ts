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
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';

/**
 * Opportunities and everything hanging off them (FR-04.2–04.9, FR-09.5).
 *
 * Mirrors `db/migrations/pipeline/V202609110920__pipeline_opportunity.sql` and
 * `V202609111010__pipeline_opportunity_full.sql`. The migrations remain
 * authoritative for the trigger, the partial indexes, RLS and the grants —
 * `opportunity_stage_history` has INSERT and SELECT only, and no ORM can say
 * that.
 */
export const opportunity = pgTable(
  'opportunity',
  {
    id: uuid('id').primaryKey(),
    tenantId: uuid('tenant_id').notNull(),
    ownerId: uuid('owner_id').notNull(),
    ownerTeamId: uuid('owner_team_id'),

    accountId: uuid('account_id').notNull(),
    primaryContactId: uuid('primary_contact_id'),
    pipelineId: uuid('pipeline_id').notNull(),
    stageId: uuid('stage_id').notNull(),

    name: text('name').notNull(),
    amount: numeric('amount').notNull(),
    currency: text('currency').notNull(),
    amountBase: numeric('amount_base').notNull(),
    fxRate: numeric('fx_rate'),
    fxRateDate: date('fx_rate_date'),

    probability: smallint('probability').notNull(),
    probabilityOverridden: boolean('probability_overridden').notNull(),
    expectedClose: date('expected_close'),
    forecastCategory: text('forecast_category').notNull(),
    forecastOverridden: boolean('forecast_overridden').notNull(),
    dealType: text('deal_type').notNull(),
    businessLine: text('business_line').notNull(),
    status: text('status').notNull(),

    nextStep: text('next_step'),
    nextStepDate: date('next_step_date'),
    competitor: text('competitor'),
    competitorId: uuid('competitor_id'),
    lossReasonId: uuid('loss_reason_id'),
    sourceId: uuid('source_id'),
    convertedFromLeadId: uuid('converted_from_lead_id'),
    subscriptionId: uuid('subscription_id'),

    poNumber: text('po_number'),
    signedDocumentId: uuid('signed_document_id'),
    handoffSummary: jsonb('handoff_summary'),
    amountLocked: boolean('amount_locked').notNull(),

    qualification: jsonb('qualification').notNull(),

    stageEnteredAt: timestamp('stage_entered_at', { withTimezone: true }).notNull(),
    lastActivityAt: timestamp('last_activity_at', { withTimezone: true }),
    wonAt: timestamp('won_at', { withTimezone: true }),
    lostAt: timestamp('lost_at', { withTimezone: true }),
    closedBy: uuid('closed_by'),

    customFields: jsonb('custom_fields').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull(),
    createdBy: uuid('created_by'),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull(),
    updatedBy: uuid('updated_by'),
    deletedAt: timestamp('deleted_at', { withTimezone: true }),
  },
  (table) => [
    index('idx_opp_board').on(table.tenantId, table.pipelineId, table.stageId),
    index('idx_opp_owner').on(table.tenantId, table.ownerId, table.status),
    index('idx_opp_stale').on(table.tenantId, table.lastActivityAt),
  ],
);

export const opportunityLineItem = pgTable(
  'opportunity_line_item',
  {
    id: uuid('id').primaryKey(),
    tenantId: uuid('tenant_id').notNull(),
    opportunityId: uuid('opportunity_id').notNull(),
    productId: uuid('product_id'),
    description: text('description').notNull(),
    quantity: numeric('quantity').notNull(),
    unitRate: numeric('unit_rate').notNull(),
    discountPct: numeric('discount_pct').notNull(),
    lineTotal: numeric('line_total').notNull(),
    position: integer('position').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull(),
    createdBy: uuid('created_by'),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull(),
    updatedBy: uuid('updated_by'),
  },
  (table) => [
    index('idx_line_item_opportunity').on(table.opportunityId, table.position),
  ],
);

export const opportunitySplit = pgTable('opportunity_split', {
  id: uuid('id').primaryKey(),
  tenantId: uuid('tenant_id').notNull(),
  opportunityId: uuid('opportunity_id').notNull(),
  userId: uuid('user_id').notNull(),
  percent: numeric('percent').notNull(),
  role: text('role').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull(),
  createdBy: uuid('created_by'),
});

/** Append-only: INSERT and SELECT are the only grants (migration 0011). */
export const opportunityStageHistory = pgTable(
  'opportunity_stage_history',
  {
    id: uuid('id').primaryKey(),
    tenantId: uuid('tenant_id').notNull(),
    opportunityId: uuid('opportunity_id').notNull(),
    fromStageId: uuid('from_stage_id'),
    toStageId: uuid('to_stage_id').notNull(),
    hoursInFromStage: numeric('hours_in_from_stage'),
    changedAt: timestamp('changed_at', { withTimezone: true }).notNull(),
    changedBy: uuid('changed_by'),
  },
  (table) => [
    index('idx_stage_history_opportunity').on(table.opportunityId, table.changedAt),
  ],
);

export const quota = pgTable(
  'quota',
  {
    id: uuid('id').primaryKey(),
    tenantId: uuid('tenant_id').notNull(),
    userId: uuid('user_id'),
    teamId: uuid('team_id'),
    pipelineId: uuid('pipeline_id'),
    periodStart: date('period_start').notNull(),
    periodEnd: date('period_end').notNull(),
    targetAmountBase: numeric('target_amount_base').notNull(),
    metric: text('metric').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull(),
    createdBy: uuid('created_by'),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull(),
    updatedBy: uuid('updated_by'),
  },
  (table) => [index('idx_quota_period').on(table.tenantId, table.periodStart)],
);

export const competitor = pgTable(
  'competitor',
  {
    id: uuid('id').primaryKey(),
    tenantId: uuid('tenant_id').notNull(),
    name: text('name').notNull(),
    website: text('website'),
    notes: text('notes'),
    active: boolean('active').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull(),
    createdBy: uuid('created_by'),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull(),
    updatedBy: uuid('updated_by'),
  },
  (table) => [uniqueIndex('uq_competitor_name').on(table.tenantId, table.name)],
);

export const product = pgTable('product', {
  id: uuid('id').primaryKey(),
  tenantId: uuid('tenant_id').notNull(),
  name: text('name').notNull(),
  code: text('code'),
  unit: text('unit').notNull(),
  rate: numeric('rate').notNull(),
  currency: text('currency').notNull(),
  businessLine: text('business_line'),
  active: boolean('active').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull(),
  createdBy: uuid('created_by'),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull(),
  updatedBy: uuid('updated_by'),
});
