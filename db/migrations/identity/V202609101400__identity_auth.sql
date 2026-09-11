-- Migration 0002 — identity: authentication, sessions and access control.
--
-- Migration 0001 created the identity *records* (app_user, role, permission,
-- role_permission, team, territory). This adds what turns them into a working
-- access-control system: sessions, invitations, and the field-level permission
-- table that FR-01.4 needs.
--
-- FR-01.1 login and lockout · FR-01.4 RBAC with record and field restrictions
-- FR-01.5 sessions · FR-01.6 invitation, deactivation, ownership transfer
--
-- SSO (FR-01.2) and TOTP (FR-01.3) are out of the MVP; no columns are added for
-- them here. `app_user.password_hash` is already nullable for the SSO-only user
-- that FR-01.2 will introduce, so adding it later is additive.

-- ---------------------------------------------------------------------------
-- user_session (FR-01.5)
--
-- The server-side session registry. A JWT alone cannot be revoked, so "log this
-- device out and have it stop working within 60 seconds" (FR-01.5) is only
-- possible if every access token is checked against a row that can be marked
-- revoked. That check is the whole reason this table exists.
--
-- Two independent deadlines, because they answer different questions:
--   idle_expires_at     — has this session been unused for 8 hours?
--   absolute_expires_at — has it existed for 24 hours, however active?
-- The first slides on each refresh; the second never moves.
--
-- Only the refresh token's HASH is stored. A leaked database backup must not
-- yield usable credentials, which is the same reason password_hash exists.
-- ---------------------------------------------------------------------------
CREATE TABLE user_session (
    id                  uuid PRIMARY KEY,
    tenant_id           uuid NOT NULL REFERENCES tenant (id),
    user_id             uuid NOT NULL REFERENCES app_user (id) ON DELETE CASCADE,
    -- SHA-256 of the refresh token. Not Argon2: this is a 256-bit random value,
    -- not a low-entropy human secret, so there is nothing to slow down a
    -- brute force against — and refresh happens on a hot path.
    refresh_token_hash  text NOT NULL,
    -- Rotation counter. A refresh token is single-use; presenting an old one
    -- means it was captured, and the whole session is revoked (see below).
    rotation            integer NOT NULL DEFAULT 0,
    device_label        text,
    user_agent          text,
    ip                  inet,
    created_at          timestamptz NOT NULL DEFAULT now(),
    last_seen_at        timestamptz NOT NULL DEFAULT now(),
    idle_expires_at     timestamptz NOT NULL,
    absolute_expires_at timestamptz NOT NULL,
    revoked_at          timestamptz,
    -- 'logout' | 'remote' | 'reuse-detected' | 'deactivated' | 'expired'
    revoked_reason      text,
    CONSTRAINT uq_user_session_refresh UNIQUE (refresh_token_hash),
    CONSTRAINT chk_user_session_revoked_reason
        CHECK (revoked_at IS NULL OR revoked_reason IS NOT NULL)
);

-- The device list (FR-01.5) and the revoke-all path on deactivation (FR-01.6).
CREATE INDEX idx_user_session_user
    ON user_session (tenant_id, user_id, last_seen_at DESC)
    WHERE revoked_at IS NULL;

-- The retention job's only query.
CREATE INDEX idx_user_session_expiry ON user_session (absolute_expires_at);

-- ---------------------------------------------------------------------------
-- user_invitation (FR-01.6)
--
-- An invited user exists in app_user with status 'invited' and no password;
-- this holds the single-use token that lets them set one. Kept separate from
-- app_user so the token can be rotated and expired without touching the user
-- record, and so an expired invitation leaves no half-usable credential behind.
-- ---------------------------------------------------------------------------
CREATE TABLE user_invitation (
    id          uuid PRIMARY KEY,
    tenant_id   uuid NOT NULL REFERENCES tenant (id),
    user_id     uuid NOT NULL REFERENCES app_user (id) ON DELETE CASCADE,
    token_hash  text NOT NULL,
    invited_by  uuid REFERENCES app_user (id),
    expires_at  timestamptz NOT NULL,
    accepted_at timestamptz,
    created_at  timestamptz NOT NULL DEFAULT now(),
    CONSTRAINT uq_user_invitation_token UNIQUE (token_hash)
);

CREATE INDEX idx_user_invitation_user
    ON user_invitation (tenant_id, user_id)
    WHERE accepted_at IS NULL;

-- ---------------------------------------------------------------------------
-- field_permission (FR-01.4)
--
-- Per role, per object, per field. The acceptance criterion is that a hidden
-- field is *absent from the API payload*, not merely hidden in the UI — so this
-- table drives a serialisation mask, and a write naming a hidden field is
-- rejected.
--
-- Absence of a row means visible-and-writable. Storing only the exceptions
-- keeps the table small and means adding a field to an object does not require
-- a row per role before anyone can see it.
-- ---------------------------------------------------------------------------
CREATE TABLE field_permission (
    id          uuid PRIMARY KEY,
    tenant_id   uuid NOT NULL REFERENCES tenant (id),
    role_id     uuid NOT NULL REFERENCES role (id) ON DELETE CASCADE,
    -- 'lead' | 'opportunity' | 'account' | 'contact' ...
    object_type text NOT NULL,
    -- A column name, or `cf.<key>` for a custom field (TAD 2.9).
    field_key   text NOT NULL,
    -- hidden: absent from responses, rejected on write
    -- read:   present in responses, rejected on write
    visibility  text NOT NULL,
    created_at  timestamptz NOT NULL DEFAULT now(),
    updated_at  timestamptz NOT NULL DEFAULT now(),
    CONSTRAINT uq_field_permission UNIQUE (tenant_id, role_id, object_type, field_key),
    CONSTRAINT chk_field_permission_visibility
        CHECK (visibility IN ('hidden', 'read'))
);

CREATE INDEX idx_field_permission_lookup
    ON field_permission (tenant_id, role_id, object_type);

-- ---------------------------------------------------------------------------
-- app_user additions (FR-01.6)
--
-- Deactivation is not a delete: history stays attributed to the user, so the
-- row survives and only its status changes. These columns record who did it,
-- when, and where the open records went — the last is what makes the
-- "deactivating prompts for a reassignment target; all open records move"
-- criterion auditable after the fact.
-- ---------------------------------------------------------------------------
ALTER TABLE app_user
    ADD COLUMN deactivated_at        timestamptz,
    ADD COLUMN deactivated_by        uuid REFERENCES app_user (id),
    ADD COLUMN records_transferred_to uuid REFERENCES app_user (id),
    ADD COLUMN last_login_at         timestamptz,
    -- TAD 3.1 requires created_by and updated_by on every business table.
    -- Migration 0001 gave app_user created_at and updated_at but not these,
    -- which meant an invitation could not record who sent it — exactly the
    -- question FR-01.6's audit trail exists to answer. Added here rather than
    -- by editing 0001, because a shipped migration is immutable.
    ADD COLUMN created_by            uuid,
    ADD COLUMN updated_by            uuid,
    -- Set when a password is changed or a session is force-revoked. Any access
    -- token minted before this instant is refused even if its own expiry has
    -- not passed, which is what makes a password change end other sessions.
    ADD COLUMN sessions_valid_from   timestamptz NOT NULL DEFAULT now();

-- Login looks users up by email on every attempt; 0001 indexed the uniqueness
-- constraint but not the active-user lookup.
CREATE INDEX idx_app_user_active_email
    ON app_user (tenant_id, email)
    WHERE deleted_at IS NULL AND status = 'active';

-- ---------------------------------------------------------------------------
-- Row-level security and grants
-- ---------------------------------------------------------------------------
DO $$
DECLARE
    t text;
BEGIN
    FOREACH t IN ARRAY ARRAY['user_session', 'user_invitation', 'field_permission'] LOOP
        EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
        EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
        EXECUTE format(
            'CREATE POLICY %I ON %I
               USING (tenant_id = nullif(current_setting(''app.tenant_id'', true), '''')::uuid)
               WITH CHECK (tenant_id = nullif(current_setting(''app.tenant_id'', true), '''')::uuid)',
            t || '_tenant_isolation', t
        );
    END LOOP;
END
$$;

GRANT SELECT, INSERT, UPDATE, DELETE ON
    user_session, user_invitation, field_permission
TO crm_app;
