import { sql } from 'drizzle-orm';
import {
  boolean,
  index,
  inet,
  integer,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';

/**
 * Identity tables (FR-01), as Drizzle sees them.
 *
 * The SQL migrations are the DDL of record — partitioning, RLS policies and
 * grants have no declarative equivalent here (CLAUDE.md). This file is the
 * typed view queries are built from, and it must stay in step with
 * `db/migrations/_foundation/V202609101200` and
 * `db/migrations/identity/V202609101400`.
 *
 * Everything is private to this module. No other module imports it; a module
 * that needs a user reads through the service exported from `index.ts`.
 */

export const tenant = pgTable('tenant', {
  id: uuid('id').primaryKey(),
  name: text('name').notNull(),
  region: text('region').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull(),
});

export const role = pgTable(
  'role',
  {
    id: uuid('id').primaryKey(),
    tenantId: uuid('tenant_id').notNull(),
    key: text('key').notNull(),
    name: text('name').notNull(),
    isSystem: boolean('is_system').notNull().default(false),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull(),
    deletedAt: timestamp('deleted_at', { withTimezone: true }),
  },
  (table) => [uniqueIndex('uq_role_key').on(table.tenantId, table.key)],
);

export const permission = pgTable('permission', {
  id: uuid('id').primaryKey(),
  key: text('key').notNull(),
  description: text('description').notNull(),
});

export const rolePermission = pgTable(
  'role_permission',
  {
    roleId: uuid('role_id').notNull(),
    permissionId: uuid('permission_id').notNull(),
    tenantId: uuid('tenant_id').notNull(),
    /** own | team | all — how wide the capability is held (TAD 2.5). */
    scope: text('scope').notNull().default('own'),
    grantedAt: timestamp('granted_at', { withTimezone: true }).notNull(),
  },
  (table) => [primaryKey({ columns: [table.roleId, table.permissionId] })],
);

export const team = pgTable('team', {
  id: uuid('id').primaryKey(),
  tenantId: uuid('tenant_id').notNull(),
  name: text('name').notNull(),
  parentTeamId: uuid('parent_team_id'),
  managerId: uuid('manager_id'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull(),
  deletedAt: timestamp('deleted_at', { withTimezone: true }),
});

export const territory = pgTable('territory', {
  id: uuid('id').primaryKey(),
  tenantId: uuid('tenant_id').notNull(),
  name: text('name').notNull(),
  code: text('code').notNull(),
  /** IANA zone. Business-hour maths happens in the app, never in SQL. */
  timezone: text('timezone').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull(),
  deletedAt: timestamp('deleted_at', { withTimezone: true }),
});

export const appUser = pgTable(
  'app_user',
  {
    id: uuid('id').primaryKey(),
    tenantId: uuid('tenant_id').notNull(),
    /** citext in the database, so lookups are case-insensitive. */
    email: text('email').notNull(),
    fullName: text('full_name').notNull(),
    roleId: uuid('role_id').notNull(),
    teamId: uuid('team_id'),
    timezone: text('timezone').notNull(),
    /** invited | active | suspended | deactivated */
    status: text('status').notNull(),
    /** Argon2id. Null for an invited user who has not set one yet. */
    passwordHash: text('password_hash'),
    mfaEnabled: boolean('mfa_enabled').notNull().default(false),
    lastLoginAt: timestamp('last_login_at', { withTimezone: true }),
    /**
     * Tokens minted before this instant are refused regardless of their own
     * expiry. Moving it forward is how a password change or an admin action
     * ends every existing session at once (FR-01.5).
     */
    sessionsValidFrom: timestamp('sessions_valid_from', { withTimezone: true }).notNull(),
    deactivatedAt: timestamp('deactivated_at', { withTimezone: true }),
    deactivatedBy: uuid('deactivated_by'),
    recordsTransferredTo: uuid('records_transferred_to'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull(),
    createdBy: uuid('created_by'),
    updatedBy: uuid('updated_by'),
    deletedAt: timestamp('deleted_at', { withTimezone: true }),
  },
  (table) => [
    uniqueIndex('uq_app_user_email').on(table.tenantId, table.email),
    index('idx_app_user_team')
      .on(table.tenantId, table.teamId)
      .where(sql`${table.deletedAt} IS NULL`),
  ],
);

export const userTerritory = pgTable(
  'user_territory',
  {
    userId: uuid('user_id').notNull(),
    territoryId: uuid('territory_id').notNull(),
    tenantId: uuid('tenant_id').notNull(),
  },
  (table) => [primaryKey({ columns: [table.userId, table.territoryId] })],
);

/**
 * The server-side session registry (FR-01.5).
 *
 * A JWT that cannot be revoked makes "log this device out" a lie, so every
 * access token is checked against a row here. That is a read per request; it is
 * the price of remote logout being real, and it is a primary-key lookup.
 */
export const userSession = pgTable(
  'user_session',
  {
    id: uuid('id').primaryKey(),
    tenantId: uuid('tenant_id').notNull(),
    userId: uuid('user_id').notNull(),
    /** SHA-256 of the refresh token; the token itself is never stored. */
    refreshTokenHash: text('refresh_token_hash').notNull(),
    rotation: integer('rotation').notNull().default(0),
    deviceLabel: text('device_label'),
    userAgent: text('user_agent'),
    ip: inet('ip'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull(),
    lastSeenAt: timestamp('last_seen_at', { withTimezone: true }).notNull(),
    /** Slides forward on every refresh — the 8 h idle timeout. */
    idleExpiresAt: timestamp('idle_expires_at', { withTimezone: true }).notNull(),
    /** Never moves — the 24 h absolute timeout. */
    absoluteExpiresAt: timestamp('absolute_expires_at', { withTimezone: true }).notNull(),
    revokedAt: timestamp('revoked_at', { withTimezone: true }),
    revokedReason: text('revoked_reason'),
  },
  (table) => [
    uniqueIndex('uq_user_session_refresh').on(table.refreshTokenHash),
    index('idx_user_session_user')
      .on(table.tenantId, table.userId, table.lastSeenAt)
      .where(sql`${table.revokedAt} IS NULL`),
  ],
);

export const userInvitation = pgTable(
  'user_invitation',
  {
    id: uuid('id').primaryKey(),
    tenantId: uuid('tenant_id').notNull(),
    userId: uuid('user_id').notNull(),
    tokenHash: text('token_hash').notNull(),
    invitedBy: uuid('invited_by'),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    acceptedAt: timestamp('accepted_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull(),
  },
  (table) => [uniqueIndex('uq_user_invitation_token').on(table.tokenHash)],
);

/**
 * Field-level restrictions (FR-01.4).
 *
 * Only exceptions are stored — no row means visible and writable. A hidden
 * field is absent from the payload, not blanked, and a write naming it is
 * rejected.
 */
export const fieldPermission = pgTable(
  'field_permission',
  {
    id: uuid('id').primaryKey(),
    tenantId: uuid('tenant_id').notNull(),
    roleId: uuid('role_id').notNull(),
    objectType: text('object_type').notNull(),
    /** A column name, or `cf.<key>` for a custom field. */
    fieldKey: text('field_key').notNull(),
    /** hidden | read */
    visibility: text('visibility').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull(),
  },
  (table) => [
    uniqueIndex('uq_field_permission').on(
      table.tenantId,
      table.roleId,
      table.objectType,
      table.fieldKey,
    ),
    index('idx_field_permission_lookup').on(
      table.tenantId,
      table.roleId,
      table.objectType,
    ),
  ],
);

// `business_hours` and `holiday` are deliberately NOT declared here. They are
// `admin`'s tables (FR-16.1), and re-declaring another module's table is the
// same boundary violation as importing its schema — it just hides better. A
// territory response that needs working hours asks the admin module through
// its public service.
