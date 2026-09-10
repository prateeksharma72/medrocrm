-- Migration 0001 — foundation.
--
-- Extensions, shared enums, the identity tables every other module points at,
-- and the three infrastructure tables the event pipeline needs: outbox,
-- integration_inbound_event and audit_event.
--
-- Sources: TAD Appendix A (verbatim where it specifies a table), TAD 3.3 for
-- tables Appendix A names but does not spell out, TAD 3.1 for conventions and
-- TAD 3.6 for partitioning.
--
-- Runs as crm_migrate. Feature tables (lead, account, opportunity, activity …)
-- arrive in their own module migrations as those modules are built.

-- ---------------------------------------------------------------------------
-- Extensions (TAD 1.3)
-- ---------------------------------------------------------------------------
CREATE EXTENSION IF NOT EXISTS pg_trgm;    -- fuzzy name+company dedupe (FR-02.4)
CREATE EXTENSION IF NOT EXISTS citext;     -- case-insensitive email columns
CREATE EXTENSION IF NOT EXISTS btree_gin;  -- composite GIN on tenant_id + jsonb

-- ---------------------------------------------------------------------------
-- Enums (TAD Appendix A)
--
-- Only for closed sets that never change at runtime (TAD 3.1). Admin-editable
-- sets — loss_reason, industry, unqualified_reason — are text plus a picklist
-- table, because adding a value must never require a migration (FR-16.1).
-- ---------------------------------------------------------------------------
CREATE TYPE business_line AS ENUM ('services', 'medroworks', 'both');

CREATE TYPE lead_status AS ENUM (
    'new', 'contacted', 'working', 'qualified',
    'converted', 'unqualified', 'nurture'
);

CREATE TYPE opp_status AS ENUM ('open', 'won', 'lost');

CREATE TYPE forecast_cat AS ENUM ('pipeline', 'best_case', 'commit', 'omitted');

CREATE TYPE related_type AS ENUM ('lead', 'contact', 'account', 'opportunity');

-- ---------------------------------------------------------------------------
-- identity (TAD 3.3)
-- ---------------------------------------------------------------------------

-- The tenant root. One row in v1 (FRD non-goal 2.4); everything else carries a
-- tenant_id so productisation is a routing change, not a migration (ADR-05).
CREATE TABLE tenant (
    id          uuid PRIMARY KEY,
    name        text NOT NULL,
    region      text NOT NULL DEFAULT 'ap-south-1',
    created_at  timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE role (
    id          uuid PRIMARY KEY,
    tenant_id   uuid NOT NULL REFERENCES tenant (id),
    -- Stable machine key: super_admin, sales_manager, sales_rep, customer_success,
    -- pre_sales, marketing, read_only (FRD 3.2).
    key         text NOT NULL,
    name        text NOT NULL,
    -- System roles ship with the product and cannot be deleted or renamed.
    is_system   boolean NOT NULL DEFAULT false,
    created_at  timestamptz NOT NULL DEFAULT now(),
    updated_at  timestamptz NOT NULL DEFAULT now(),
    deleted_at  timestamptz,
    CONSTRAINT uq_role_key UNIQUE (tenant_id, key)
);

-- The capability x role matrix of FRD 3.3, stored as rows so the matrix is
-- configuration rather than a deployment (TAD 2.5).
CREATE TABLE permission (
    id          uuid PRIMARY KEY,
    -- e.g. lead.read, lead.write, deal.reassign, export.bulk, audit.read
    key         text NOT NULL,
    description text NOT NULL,
    CONSTRAINT uq_permission_key UNIQUE (key)
);

CREATE TABLE role_permission (
    role_id       uuid NOT NULL REFERENCES role (id) ON DELETE CASCADE,
    permission_id uuid NOT NULL REFERENCES permission (id) ON DELETE CASCADE,
    tenant_id     uuid NOT NULL REFERENCES tenant (id),
    -- Scope narrows a capability without a second permission row: 'all' for a
    -- manager, 'team' for a rep, 'own' for an individual contributor. Managers'
    -- broader reach is a wider scope through the same predicate, never a
    -- bypass (TAD 2.5).
    scope         text NOT NULL DEFAULT 'own',
    granted_at    timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (role_id, permission_id),
    CONSTRAINT chk_role_permission_scope CHECK (scope IN ('own', 'team', 'all'))
);

CREATE TABLE team (
    id          uuid PRIMARY KEY,
    tenant_id   uuid NOT NULL REFERENCES tenant (id),
    name        text NOT NULL,
    parent_team_id uuid REFERENCES team (id),
    manager_id  uuid,  -- FK added after app_user exists
    created_at  timestamptz NOT NULL DEFAULT now(),
    updated_at  timestamptz NOT NULL DEFAULT now(),
    deleted_at  timestamptz,
    CONSTRAINT uq_team_name UNIQUE (tenant_id, name)
);

-- Territory drives assignment routing and, through business hours, every SLA
-- deadline (FR-02.8, FR-03.4). The timezone lives here because business-hour
-- maths happens in the app, never in SQL (TAD 3.1).
CREATE TABLE territory (
    id          uuid PRIMARY KEY,
    tenant_id   uuid NOT NULL REFERENCES tenant (id),
    -- India, UAE, Other GCC, US, EU/UK, Rest of world (FRD Appendix A)
    name        text NOT NULL,
    code        text NOT NULL,
    timezone    text NOT NULL DEFAULT 'Asia/Kolkata',
    created_at  timestamptz NOT NULL DEFAULT now(),
    updated_at  timestamptz NOT NULL DEFAULT now(),
    deleted_at  timestamptz,
    CONSTRAINT uq_territory_code UNIQUE (tenant_id, code)
);

-- TAD Appendix A, with team/role FKs made real now that both tables exist.
CREATE TABLE app_user (
    id            uuid PRIMARY KEY,
    tenant_id     uuid NOT NULL REFERENCES tenant (id),
    email         citext NOT NULL,
    full_name     text NOT NULL,
    role_id       uuid NOT NULL REFERENCES role (id),
    team_id       uuid REFERENCES team (id),
    timezone      text NOT NULL DEFAULT 'Asia/Kolkata',
    status        text NOT NULL DEFAULT 'active',
    -- Argon2id (TAD 2.11). NULL for SSO-only users, who have no local password
    -- to steal (FR-01.2).
    password_hash text,
    mfa_enabled   boolean NOT NULL DEFAULT false,
    created_at    timestamptz NOT NULL DEFAULT now(),
    updated_at    timestamptz NOT NULL DEFAULT now(),
    deleted_at    timestamptz,
    CONSTRAINT uq_app_user_email UNIQUE (tenant_id, email),
    CONSTRAINT chk_app_user_status
        CHECK (status IN ('invited', 'active', 'suspended', 'deactivated'))
);

ALTER TABLE team
    ADD CONSTRAINT fk_team_manager
    FOREIGN KEY (manager_id) REFERENCES app_user (id);

-- A user works several territories (an SDR covering India and UAE), so this is
-- many-to-many rather than a column on app_user.
CREATE TABLE user_territory (
    user_id      uuid NOT NULL REFERENCES app_user (id) ON DELETE CASCADE,
    territory_id uuid NOT NULL REFERENCES territory (id) ON DELETE CASCADE,
    tenant_id    uuid NOT NULL REFERENCES tenant (id),
    PRIMARY KEY (user_id, territory_id)
);

CREATE INDEX idx_app_user_team
    ON app_user (tenant_id, team_id)
    WHERE deleted_at IS NULL;

-- ---------------------------------------------------------------------------
-- outbox (ADR-03)
--
-- Written in the producing transaction; drained by the relay, which fans one
-- row out to every subscribed consumer group. Not partitioned: retention keeps
-- it to 30 days after completion (TAD 3.6) and the partial index below means
-- the relay only ever scans the pending backlog.
-- ---------------------------------------------------------------------------
CREATE TABLE outbox (
    id             uuid PRIMARY KEY,
    tenant_id      uuid NOT NULL REFERENCES tenant (id),
    aggregate_type text NOT NULL,
    aggregate_id   uuid NOT NULL,
    event_type     text NOT NULL,
    payload        jsonb NOT NULL,
    actor_id       uuid,          -- NULL for system/scheduler-originated events
    correlation_id uuid NOT NULL,
    causation_id   uuid,          -- the loop-guard chain (FR-08.4)
    status         text NOT NULL DEFAULT 'pending',
    attempts       integer NOT NULL DEFAULT 0,
    last_error     text,
    occurred_at    timestamptz NOT NULL DEFAULT now(),
    created_at     timestamptz NOT NULL DEFAULT now(),
    published_at   timestamptz,
    CONSTRAINT chk_outbox_status
        CHECK (status IN ('pending', 'published', 'failed'))
);

-- The relay's only query, and the reason it stays fast as the table grows.
CREATE INDEX idx_outbox_pending
    ON outbox (created_at)
    WHERE status = 'pending';

-- For the admin error queue and the retention purge.
CREATE INDEX idx_outbox_failed
    ON outbox (tenant_id, created_at DESC)
    WHERE status = 'failed';

-- ---------------------------------------------------------------------------
-- processed_event (ADR-03)
--
-- The durable half of consumer idempotency. Redis carries the fast path with a
-- 7-day TTL; this is what still holds when Redis is flushed or fails over.
-- Inserted in the same transaction as the handler's own writes, so "did the
-- work" and "recorded the work" cannot come apart.
-- ---------------------------------------------------------------------------
CREATE TABLE processed_event (
    consumer_group text NOT NULL,
    event_id       uuid NOT NULL,
    tenant_id      uuid NOT NULL REFERENCES tenant (id),
    event_type     text NOT NULL,
    processed_at   timestamptz NOT NULL DEFAULT now(),
    -- The same event legitimately runs once per group, exactly once within one.
    PRIMARY KEY (consumer_group, event_id)
);

CREATE INDEX idx_processed_event_purge ON processed_event (processed_at);

-- ---------------------------------------------------------------------------
-- integration_inbound_event (TAD 2.7, Appendix A)
--
-- The durable inbox: every webhook lands here before any processing, so a
-- provider retry cannot create a second lead (FR-10.2) and a failed payload is
-- still on disk for the admin error queue to replay (FR-10.1).
--
-- Partitioned monthly (TAD 3.6); the unique key that enforces idempotency must
-- therefore include the partition key.
-- ---------------------------------------------------------------------------
CREATE TABLE integration_inbound_event (
    id           uuid NOT NULL,
    tenant_id    uuid NOT NULL REFERENCES tenant (id),
    provider     text NOT NULL,
    external_id  text NOT NULL,
    signature_ok boolean NOT NULL,
    payload      jsonb NOT NULL,
    status       text NOT NULL DEFAULT 'pending',
    attempts     integer NOT NULL DEFAULT 0,
    last_error   text,
    received_at  timestamptz NOT NULL DEFAULT now(),
    processed_at timestamptz,
    PRIMARY KEY (id, received_at),
    CONSTRAINT chk_inbound_status
        CHECK (status IN ('pending', 'done', 'failed'))
) PARTITION BY RANGE (received_at);

-- FR-10.2. Appendix A writes this as a table constraint; on a partitioned table
-- a unique index must contain the partition key, so received_at joins the key.
-- Idempotency is unaffected: a replay carries the same provider and external_id
-- and lands in the same partition.
CREATE UNIQUE INDEX uq_inbound_external
    ON integration_inbound_event (tenant_id, provider, external_id, received_at);

CREATE INDEX idx_inbound_pending
    ON integration_inbound_event (received_at)
    WHERE status = 'pending';

-- ---------------------------------------------------------------------------
-- audit_event (FR-14.1, TAD Appendix A)
--
-- Append-only, partitioned monthly, retained three years. crm_app may INSERT
-- and SELECT and nothing else — see the grants at the end of this file.
-- ---------------------------------------------------------------------------
CREATE TABLE audit_event (
    id          uuid NOT NULL,
    tenant_id   uuid NOT NULL REFERENCES tenant (id),
    actor_id    uuid,          -- NULL when the system acted
    action      text NOT NULL, -- create | update | delete | merge | export | login | permission
    object_type text NOT NULL,
    object_id   uuid,
    before      jsonb,
    after       jsonb,
    ip          inet,
    at          timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (id, at)
) PARTITION BY RANGE (at);

CREATE INDEX idx_audit_object
    ON audit_event (tenant_id, object_type, object_id, at DESC);

CREATE INDEX idx_audit_actor
    ON audit_event (tenant_id, actor_id, at DESC);

-- ---------------------------------------------------------------------------
-- Initial partitions
--
-- pg_partman maintains these in deployed environments. Bootstrapping the
-- current and next month here means a fresh database can accept writes
-- immediately — an INSERT with no matching partition is an error, and that
-- must not be how a new environment discovers the gap.
-- ---------------------------------------------------------------------------
DO $$
DECLARE
    month_start date := date_trunc('month', now())::date;
    target      text;
    next_month  date;
BEGIN
    FOREACH target IN ARRAY ARRAY['audit_event', 'integration_inbound_event'] LOOP
        FOR i IN 0..1 LOOP
            next_month := (month_start + (i || ' month')::interval)::date;
            EXECUTE format(
                'CREATE TABLE IF NOT EXISTS %I PARTITION OF %I
                   FOR VALUES FROM (%L) TO (%L)',
                target || '_' || to_char(next_month, 'YYYY_MM'),
                target,
                next_month,
                (next_month + interval '1 month')::date
            );
        END LOOP;
    END LOOP;
END
$$;

-- ---------------------------------------------------------------------------
-- Row-level security (ADR-05, TAD Appendix A)
--
-- Defence in depth, not the primary control — the tenant-scoped repository is.
-- FORCE is what makes it real: without it, the table owner bypasses every
-- policy, so a future change that runs the app as the owner would silently
-- disable tenancy. With FORCE, even the owner is subject to the policy.
-- ---------------------------------------------------------------------------
DO $$
DECLARE
    t text;
BEGIN
    FOREACH t IN ARRAY ARRAY[
        'app_user', 'role', 'role_permission', 'team', 'territory',
        'user_territory', 'outbox', 'processed_event',
        'integration_inbound_event', 'audit_event'
    ] LOOP
        EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
        EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
        EXECUTE format(
            'CREATE POLICY %I ON %I
               USING (tenant_id = current_setting(''app.tenant_id'', true)::uuid)
               WITH CHECK (tenant_id = current_setting(''app.tenant_id'', true)::uuid)',
            t || '_tenant_isolation', t
        );
    END LOOP;
END
$$;

-- `tenant` itself is keyed by id rather than tenant_id.
ALTER TABLE tenant ENABLE ROW LEVEL SECURITY;
ALTER TABLE tenant FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_self_isolation ON tenant
    USING (id = current_setting('app.tenant_id', true)::uuid);

-- `permission` is a global catalogue of capability keys with no tenant column;
-- it is readable by everyone and writable only by migrations.
GRANT SELECT ON permission TO crm_app;

-- ---------------------------------------------------------------------------
-- Grants (TAD 3.9, FR-14.1)
-- ---------------------------------------------------------------------------
GRANT SELECT, INSERT, UPDATE, DELETE ON
    tenant, app_user, role, role_permission, team, territory, user_territory,
    outbox, processed_event, integration_inbound_event
TO crm_app;

-- The audit table is append-only for the application. No UPDATE, no DELETE,
-- at any point, for any reason — this is the technical control behind the
-- "audit entries cannot be edited or deleted via any API" criterion.
GRANT SELECT, INSERT ON audit_event TO crm_app;
REVOKE UPDATE, DELETE ON audit_event FROM crm_app;
