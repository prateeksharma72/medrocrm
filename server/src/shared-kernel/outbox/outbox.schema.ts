import { sql } from 'drizzle-orm';
import {
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uuid,
} from 'drizzle-orm/pg-core';

/**
 * Outbox and consumer bookkeeping (ADR-03).
 *
 * These live in shared-kernel rather than in a feature module because every
 * module writes to the outbox and none of them owns it. The DDL of record is
 * the SQL migration; this file is the typed view Drizzle builds queries from.
 */

/**
 * One row per published domain event, written in the producing transaction.
 *
 * The row is the fan-out *source*, not the delivery record: the relay reads it
 * once and enqueues one job per subscribed consumer group. Retries of an
 * individual consumer happen inside BullMQ, so this table stays small and its
 * pending index stays hot.
 */
export const outbox = pgTable(
  'outbox',
  {
    id: uuid('id').primaryKey(),
    tenantId: uuid('tenant_id').notNull(),
    aggregateType: text('aggregate_type').notNull(),
    aggregateId: uuid('aggregate_id').notNull(),
    eventType: text('event_type').notNull(),
    payload: jsonb('payload').notNull(),
    actorId: uuid('actor_id'),
    correlationId: uuid('correlation_id').notNull(),
    causationId: uuid('causation_id'),
    /** pending -> published, or failed after the relay exhausts its attempts. */
    status: text('status').notNull().default('pending'),
    attempts: integer('attempts').notNull().default(0),
    lastError: text('last_error'),
    occurredAt: timestamp('occurred_at', { withTimezone: true }).notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull(),
    publishedAt: timestamp('published_at', { withTimezone: true }),
  },
  (table) => [
    // The relay's only query. Partial, so it indexes the backlog and not the
    // history: at steady state this covers a handful of rows even though the
    // table holds 30 days of published ones.
    index('idx_outbox_pending')
      .on(table.createdAt)
      .where(sql`${table.status} = 'pending'`),
  ],
);

/**
 * Durable idempotency for consumers (ADR-03).
 *
 * Redis holds the fast path with a 7-day TTL; this table is the backstop, so a
 * Redis flush or failover cannot cause a month-old event to be reprocessed.
 * Keyed by (consumer_group, event_id): the same event legitimately runs once
 * per group, and exactly once within one.
 */
export const processedEvent = pgTable(
  'processed_event',
  {
    consumerGroup: text('consumer_group').notNull(),
    eventId: uuid('event_id').notNull(),
    tenantId: uuid('tenant_id').notNull(),
    eventType: text('event_type').notNull(),
    processedAt: timestamp('processed_at', { withTimezone: true }).notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.consumerGroup, table.eventId] }),
    index('idx_processed_event_purge').on(table.processedAt),
  ],
);
