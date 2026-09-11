import {
  bigint,
  boolean,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';

/**
 * The `activity` module's tables (FR-05).
 *
 * Mirrors `db/migrations/activity/V202609111100__activity_core.sql`. The
 * migration stays authoritative for what Drizzle cannot express: the monthly
 * range partitioning on `activity`, the composite (id, occurred_at) primary key
 * partitioning forces, RLS, and the partial indexes the timeline depends on.
 */
export const activity = pgTable(
  'activity',
  {
    id: uuid('id').notNull(),
    tenantId: uuid('tenant_id').notNull(),
    type: text('type').notNull(),

    relatedType: text('related_type').notNull(),
    relatedId: uuid('related_id').notNull(),

    subject: text('subject'),
    body: text('body'),
    isSystem: boolean('is_system').notNull(),

    outcome: text('outcome'),
    durationSeconds: integer('duration_seconds'),
    direction: text('direction'),

    userId: uuid('user_id'),
    sourceEventId: uuid('source_event_id'),

    metadata: jsonb('metadata').notNull(),
    occurredAt: timestamp('occurred_at', { withTimezone: true }).notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull(),
    createdBy: uuid('created_by'),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull(),
    updatedBy: uuid('updated_by'),
    deletedAt: timestamp('deleted_at', { withTimezone: true }),
  },
  (table) => [
    // The partition key must be part of the primary key.
    primaryKey({ columns: [table.id, table.occurredAt] }),
    index('idx_activity_timeline').on(
      table.tenantId,
      table.relatedType,
      table.relatedId,
      table.occurredAt,
    ),
  ],
);

export const activityLink = pgTable(
  'activity_link',
  {
    activityId: uuid('activity_id').notNull(),
    activityAt: timestamp('activity_at', { withTimezone: true }).notNull(),
    tenantId: uuid('tenant_id').notNull(),
    relatedType: text('related_type').notNull(),
    relatedId: uuid('related_id').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull(),
  },
  (table) => [
    primaryKey({
      columns: [
        table.activityId,
        table.activityAt,
        table.relatedType,
        table.relatedId,
      ],
    }),
  ],
);

export const task = pgTable(
  'task',
  {
    id: uuid('id').primaryKey(),
    tenantId: uuid('tenant_id').notNull(),

    title: text('title').notNull(),
    description: text('description'),
    type: text('type').notNull(),
    priority: text('priority').notNull(),
    status: text('status').notNull(),

    assigneeId: uuid('assignee_id').notNull(),
    assigneeTeamId: uuid('assignee_team_id'),

    relatedType: text('related_type'),
    relatedId: uuid('related_id'),

    dueAt: timestamp('due_at', { withTimezone: true }),
    completedAt: timestamp('completed_at', { withTimezone: true }),
    completionActivityId: uuid('completion_activity_id'),

    recurrence: text('recurrence'),
    recurrenceParentId: uuid('recurrence_parent_id'),
    playbookStepId: uuid('playbook_step_id'),

    createdAt: timestamp('created_at', { withTimezone: true }).notNull(),
    createdBy: uuid('created_by'),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull(),
    updatedBy: uuid('updated_by'),
    deletedAt: timestamp('deleted_at', { withTimezone: true }),
  },
  (table) => [
    index('idx_task_mine').on(table.tenantId, table.assigneeId, table.dueAt),
    index('idx_task_related').on(
      table.tenantId,
      table.relatedType,
      table.relatedId,
    ),
  ],
);

export const taskReminder = pgTable(
  'task_reminder',
  {
    id: uuid('id').primaryKey(),
    tenantId: uuid('tenant_id').notNull(),
    taskId: uuid('task_id').notNull(),
    remindAt: timestamp('remind_at', { withTimezone: true }).notNull(),
    channel: text('channel').notNull(),
    firedAt: timestamp('fired_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull(),
  },
  (table) => [index('idx_task_reminder_due').on(table.remindAt)],
);

export const playbook = pgTable(
  'playbook',
  {
    id: uuid('id').primaryKey(),
    tenantId: uuid('tenant_id').notNull(),
    key: text('key').notNull(),
    name: text('name').notNull(),
    description: text('description'),
    appliesTo: text('applies_to').notNull(),
    businessLine: text('business_line'),
    active: boolean('active').notNull(),
    isSystem: boolean('is_system').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull(),
    createdBy: uuid('created_by'),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull(),
    updatedBy: uuid('updated_by'),
  },
  (table) => [uniqueIndex('uq_playbook_key').on(table.tenantId, table.key)],
);

export const playbookStep = pgTable(
  'playbook_step',
  {
    id: uuid('id').primaryKey(),
    tenantId: uuid('tenant_id').notNull(),
    playbookId: uuid('playbook_id').notNull(),
    position: integer('position').notNull(),
    title: text('title').notNull(),
    description: text('description'),
    taskType: text('task_type').notNull(),
    priority: text('priority').notNull(),
    offsetDays: integer('offset_days').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull(),
  },
  (table) => [
    uniqueIndex('uq_playbook_step_position').on(table.playbookId, table.position),
  ],
);

export const playbookApplication = pgTable(
  'playbook_application',
  {
    id: uuid('id').primaryKey(),
    tenantId: uuid('tenant_id').notNull(),
    playbookId: uuid('playbook_id').notNull(),
    relatedType: text('related_type').notNull(),
    relatedId: uuid('related_id').notNull(),
    appliedAt: timestamp('applied_at', { withTimezone: true }).notNull(),
    appliedBy: uuid('applied_by'),
    tasksCreated: integer('tasks_created').notNull(),
  },
  (table) => [
    uniqueIndex('uq_playbook_application').on(
      table.playbookId,
      table.relatedType,
      table.relatedId,
    ),
  ],
);

export const note = pgTable(
  'note',
  {
    id: uuid('id').primaryKey(),
    tenantId: uuid('tenant_id').notNull(),
    activityId: uuid('activity_id').notNull(),
    activityAt: timestamp('activity_at', { withTimezone: true }).notNull(),
    relatedType: text('related_type').notNull(),
    relatedId: uuid('related_id').notNull(),
    bodyHtml: text('body_html').notNull(),
    pinned: boolean('pinned').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull(),
    createdBy: uuid('created_by'),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull(),
    updatedBy: uuid('updated_by'),
    deletedAt: timestamp('deleted_at', { withTimezone: true }),
  },
  (table) => [
    index('idx_note_related').on(
      table.tenantId,
      table.relatedType,
      table.relatedId,
    ),
  ],
);

export const noteMention = pgTable(
  'note_mention',
  {
    noteId: uuid('note_id').notNull(),
    tenantId: uuid('tenant_id').notNull(),
    userId: uuid('user_id').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull(),
  },
  (table) => [primaryKey({ columns: [table.noteId, table.userId] })],
);

export const attachment = pgTable(
  'attachment',
  {
    id: uuid('id').primaryKey(),
    tenantId: uuid('tenant_id').notNull(),
    storageKey: text('storage_key').notNull(),
    filename: text('filename').notNull(),
    contentType: text('content_type').notNull(),
    sizeBytes: bigint('size_bytes', { mode: 'number' }).notNull(),
    checksum: text('checksum'),
    uploadedBy: uuid('uploaded_by'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull(),
    deletedAt: timestamp('deleted_at', { withTimezone: true }),
  },
  (table) => [uniqueIndex('uq_attachment_key').on(table.storageKey)],
);

export const attachmentLink = pgTable(
  'attachment_link',
  {
    attachmentId: uuid('attachment_id').notNull(),
    tenantId: uuid('tenant_id').notNull(),
    relatedType: text('related_type').notNull(),
    relatedId: uuid('related_id').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull(),
    createdBy: uuid('created_by'),
  },
  (table) => [
    primaryKey({
      columns: [table.attachmentId, table.relatedType, table.relatedId],
    }),
  ],
);
