import { sql } from 'drizzle-orm';
import {
  boolean,
  index,
  integer,
  jsonb,
  pgTable,
  smallint,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';

/**
 * Pipeline configuration (FR-04.1).
 *
 * Mirrors `db/migrations/pipeline/V202609101600__pipeline_configuration.sql`.
 * `opportunity` is not here: it arrives with FR-04.2, and a table nothing
 * writes is a guess about a shape we have not yet had to satisfy.
 */

export const pipeline = pgTable(
  'pipeline',
  {
    id: uuid('id').primaryKey(),
    tenantId: uuid('tenant_id').notNull(),
    name: text('name').notNull(),
    /** Stable machine key, so a rename does not break a report or a seed. */
    key: text('key').notNull(),
    businessLine: text('business_line').notNull(),
    position: integer('position').notNull().default(0),
    active: boolean('active').notNull().default(true),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull(),
    createdBy: uuid('created_by'),
    updatedBy: uuid('updated_by'),
    deletedAt: timestamp('deleted_at', { withTimezone: true }),
  },
  (table) => [uniqueIndex('uq_pipeline_key').on(table.tenantId, table.key)],
);

export const stage = pgTable(
  'stage',
  {
    id: uuid('id').primaryKey(),
    tenantId: uuid('tenant_id').notNull(),
    pipelineId: uuid('pipeline_id').notNull(),
    name: text('name').notNull(),
    key: text('key').notNull(),
    position: integer('position').notNull(),
    probability: smallint('probability').notNull(),
    /** open | won | lost — opportunity.status derives from this. */
    kind: text('kind').notNull().default('open'),
    /** Fields that must be set before a deal may leave this stage. */
    requiredFields: text('required_fields').array().notNull(),
    /** Exit checklist items, shown in the modal when a drag is rejected. */
    checklist: jsonb('checklist').notNull(),
    stagnationDays: integer('stagnation_days'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull(),
    deletedAt: timestamp('deleted_at', { withTimezone: true }),
  },
  (table) => [
    uniqueIndex('uq_stage_key').on(table.tenantId, table.pipelineId, table.key),
    index('idx_stage_board')
      .on(table.tenantId, table.pipelineId, table.position)
      .where(sql`${table.deletedAt} IS NULL`),
  ],
);
