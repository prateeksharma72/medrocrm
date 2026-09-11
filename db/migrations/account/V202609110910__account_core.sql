-- Migration 0007 — account and contact (FR-03.1, FR-03.2), minimal.
--
-- Built now only because FR-02.13 converts a lead into a contact, an account
-- and an opportunity, and a conversion that had nowhere to write would not be
-- a conversion. This is the subset conversion needs: enough of Appendix A that
-- FR-03 can extend it additively rather than rewrite it.
--
-- Deliberately absent until FR-03 proper: account hierarchy roll-ups, health
-- score, subscription, engagement, account_share, contact_relationship.

CREATE TABLE account (
    id            uuid PRIMARY KEY,
    tenant_id     uuid NOT NULL REFERENCES tenant (id),
    owner_id      uuid REFERENCES app_user (id),
    owner_team_id uuid REFERENCES team (id),
    territory_id  uuid REFERENCES territory (id),

    name           text NOT NULL,
    legal_name     text,
    industry       text,
    employee_count integer,
    hq_country     char(2),
    tax_id         text,
    -- prospect | customer | partner | vendor | competitor (FR-03.1)
    type           text NOT NULL DEFAULT 'prospect',
    parent_account_id uuid REFERENCES account (id),
    health_score   smallint,
    case_study_consent boolean,

    custom_fields jsonb NOT NULL DEFAULT '{}',
    created_at timestamptz NOT NULL DEFAULT now(),
    created_by uuid,
    updated_at timestamptz NOT NULL DEFAULT now(),
    updated_by uuid,
    deleted_at timestamptz
);

CREATE INDEX idx_account_owner
    ON account (tenant_id, owner_id, created_at DESC)
    WHERE deleted_at IS NULL;

CREATE INDEX idx_account_name_trgm ON account USING gin (name gin_trgm_ops);
CREATE INDEX idx_account_cf ON account USING gin (custom_fields jsonb_path_ops);

-- ---------------------------------------------------------------------------
-- account_domain
--
-- "Domain uniqueness enforced with merge suggestion" (FR-03.1), and the key
-- FR-02.13 attaches a converting lead to an existing account by. Unique here
-- and not on `lead`, because two leads from one company are normal and two
-- accounts for one domain are not.
-- ---------------------------------------------------------------------------
CREATE TABLE account_domain (
    account_id uuid NOT NULL REFERENCES account (id) ON DELETE CASCADE,
    tenant_id  uuid NOT NULL REFERENCES tenant (id),
    domain     text NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (account_id, domain)
);

CREATE UNIQUE INDEX uq_account_domain ON account_domain (tenant_id, domain);

CREATE TABLE contact (
    id            uuid PRIMARY KEY,
    tenant_id     uuid NOT NULL REFERENCES tenant (id),
    account_id    uuid NOT NULL REFERENCES account (id),
    owner_id      uuid REFERENCES app_user (id),
    owner_team_id uuid REFERENCES team (id),

    first_name text NOT NULL,
    last_name  text,
    title      text,
    buying_role text,
    linkedin_url text,
    timezone   text,
    preferred_channel text,

    consent_email    boolean NOT NULL DEFAULT false,
    consent_whatsapp boolean NOT NULL DEFAULT false,
    consent_call     boolean NOT NULL DEFAULT true,
    unsubscribed_at  timestamptz,

    custom_fields jsonb NOT NULL DEFAULT '{}',
    created_at timestamptz NOT NULL DEFAULT now(),
    created_by uuid,
    updated_at timestamptz NOT NULL DEFAULT now(),
    updated_by uuid,
    deleted_at timestamptz
);

CREATE INDEX idx_contact_account
    ON contact (tenant_id, account_id)
    WHERE deleted_at IS NULL;

CREATE TABLE contact_email (
    contact_id uuid NOT NULL REFERENCES contact (id) ON DELETE CASCADE,
    tenant_id  uuid NOT NULL REFERENCES tenant (id),
    email      citext NOT NULL,
    is_primary boolean NOT NULL DEFAULT false,
    PRIMARY KEY (contact_id, email)
);

CREATE UNIQUE INDEX uq_contact_email ON contact_email (tenant_id, email);

CREATE TABLE contact_phone (
    contact_id uuid NOT NULL REFERENCES contact (id) ON DELETE CASCADE,
    tenant_id  uuid NOT NULL REFERENCES tenant (id),
    e164       text NOT NULL,
    is_primary boolean NOT NULL DEFAULT false,
    PRIMARY KEY (contact_id, e164)
);

DO $$
DECLARE
    t text;
BEGIN
    FOREACH t IN ARRAY ARRAY[
        'account', 'account_domain', 'contact', 'contact_email', 'contact_phone'
    ] LOOP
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
    account, account_domain, contact, contact_email, contact_phone
TO crm_app;
