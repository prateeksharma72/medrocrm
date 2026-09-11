-- Migration 0010 — account and contact, in full (FR-03.1–03.5, FR-03.7).
--
-- Migration 0007 built only what lead conversion had to write. This one turns
-- that subset into the module TAD 3.3 describes: hierarchy, territory, sharing,
-- consent with a lawful basis, MedroWorks subscriptions and engagements.
--
-- Forward-only, as always: 0007 is shipped and immutable, so everything here is
-- an ALTER or a CREATE.

-- ---------------------------------------------------------------------------
-- account — the columns FR-03.1 and FR-03.4 name that 0007 left out.
-- ---------------------------------------------------------------------------
ALTER TABLE account
    ADD COLUMN website             text,
    -- FR-03.1 "HQ country, operating countries". An array rather than a join
    -- table: it is a short list of ISO codes, never joined to anything, and a
    -- GIN index answers "which accounts operate in the UAE" perfectly well.
    ADD COLUMN operating_countries char(2)[] NOT NULL DEFAULT '{}',
    -- FR-03.5: an account's subscription renewal drives the renewal pipeline,
    -- and FR-03.4 says ownership transfer of an account moves its children.
    ADD COLUMN last_activity_at    timestamptz,
    -- Set when a territory change happens, so FR-03.4's "future leads follow
    -- the new territory" is answerable without reading the audit log.
    ADD COLUMN territory_changed_at timestamptz;

-- The five values FR-03.1 lists. A CHECK and not a picklist: this set drives
-- behaviour (a customer gets a renewal pipeline, a competitor never does), so
-- it is closed by definition — CLAUDE.md's rule for admin-editable sets does
-- not apply to sets the code branches on.
ALTER TABLE account
    ADD CONSTRAINT chk_account_type
        CHECK (type IN ('prospect', 'customer', 'partner', 'vendor', 'competitor'));

-- An account may not be its own parent. Deeper cycles are refused in the
-- service, which can walk the chain; a CHECK cannot.
ALTER TABLE account
    ADD CONSTRAINT chk_account_parent_not_self
        CHECK (parent_account_id IS NULL OR parent_account_id <> id);

-- The child list and the open-deal roll-up (FR-03.1) both start here, and the
-- referencing column needs its own index or deleting a parent seq-scans the
-- table — the same defect the lead module hit on merged_into_id.
CREATE INDEX idx_account_parent
    ON account (tenant_id, parent_account_id)
    WHERE parent_account_id IS NOT NULL AND deleted_at IS NULL;

CREATE INDEX idx_account_territory
    ON account (tenant_id, territory_id, type)
    WHERE deleted_at IS NULL;

-- ---------------------------------------------------------------------------
-- account_share — FR-03.4 "team access".
--
-- Ownership is one user; sharing is how a second team reads an account without
-- widening anyone's role. Read or edit, never delete: a share is an extension
-- of visibility, not of authority.
-- ---------------------------------------------------------------------------
CREATE TABLE account_share (
    id         uuid PRIMARY KEY,
    tenant_id  uuid NOT NULL REFERENCES tenant (id),
    account_id uuid NOT NULL REFERENCES account (id) ON DELETE CASCADE,
    user_id    uuid REFERENCES app_user (id),
    team_id    uuid REFERENCES team (id),
    access     text NOT NULL DEFAULT 'read',
    created_at timestamptz NOT NULL DEFAULT now(),
    created_by uuid,

    CONSTRAINT chk_account_share_access CHECK (access IN ('read', 'edit')),
    -- Exactly one grantee. A row with both would be two grants pretending to
    -- be one, and a row with neither grants nothing to nobody.
    CONSTRAINT chk_account_share_target
        CHECK ((user_id IS NULL) <> (team_id IS NULL))
);

CREATE UNIQUE INDEX uq_account_share_user
    ON account_share (account_id, user_id) WHERE user_id IS NOT NULL;
CREATE UNIQUE INDEX uq_account_share_team
    ON account_share (account_id, team_id) WHERE team_id IS NOT NULL;
CREATE INDEX idx_account_share_lookup ON account_share (tenant_id, account_id);

-- ---------------------------------------------------------------------------
-- contact_consent — FR-03.7, FR-14.3.
--
-- One row per (contact, channel): the CURRENT state, with the lawful basis,
-- where it came from and when. The history of changes is `audit_event`, which
-- already records before/after for every write (FR-14.1) and is append-only and
-- ungrantable for UPDATE — a better evidence trail than a second table we would
-- have to protect ourselves.
--
-- `contact.consent_email` and friends stay as a denormalised copy, maintained
-- in the same transaction. The outreach gate and every list query read them,
-- and a join per contact on the send path is the wrong trade.
-- ---------------------------------------------------------------------------
CREATE TABLE contact_consent (
    id         uuid PRIMARY KEY,
    tenant_id  uuid NOT NULL REFERENCES tenant (id),
    contact_id uuid NOT NULL REFERENCES contact (id) ON DELETE CASCADE,
    channel    text NOT NULL,
    granted    boolean NOT NULL,
    -- DPDP / GDPR Article 6 / UAE PDPL. Free text would make the consent report
    -- (FR-14.3) unauditable, so the set is closed.
    basis      text NOT NULL,
    -- Where it came from: 'web_form', 'import', 'verbal', 'email_reply',
    -- 'admin'. Deliberately open — the provenance list grows with the channels.
    source     text NOT NULL,
    note       text,
    occurred_at timestamptz NOT NULL DEFAULT now(),
    created_at  timestamptz NOT NULL DEFAULT now(),
    created_by  uuid,
    updated_at  timestamptz NOT NULL DEFAULT now(),
    updated_by  uuid,

    CONSTRAINT chk_consent_channel
        CHECK (channel IN ('email', 'whatsapp', 'call', 'sms')),
    CONSTRAINT chk_consent_basis
        CHECK (basis IN ('consent', 'legitimate_interest', 'contract', 'legal_obligation'))
);

CREATE UNIQUE INDEX uq_contact_consent ON contact_consent (contact_id, channel);
CREATE INDEX idx_contact_consent_report
    ON contact_consent (tenant_id, channel, granted, occurred_at DESC);

-- FR-03.2 "multiple emails and phones with primary flag" — the phone half was
-- missing the tenant-wide uniqueness its email half already had.
CREATE UNIQUE INDEX uq_contact_phone ON contact_phone (tenant_id, e164);

-- ---------------------------------------------------------------------------
-- subscription — FR-03.5, the MedroWorks panel.
--
-- MRR is stored, not computed in a view: FR-03.5 makes it a reported figure,
-- and a plan or price change must not silently restate last quarter's revenue.
-- The formula lives in the service, snapshotted here at write time — the same
-- reasoning as amount_base on an opportunity.
-- ---------------------------------------------------------------------------
CREATE TABLE subscription (
    id         uuid PRIMARY KEY,
    tenant_id  uuid NOT NULL REFERENCES tenant (id),
    account_id uuid NOT NULL REFERENCES account (id),
    owner_id   uuid REFERENCES app_user (id),

    plan           text NOT NULL,
    employee_count integer NOT NULL,
    -- The MedroWorks tenant this subscription pays for, so a product event can
    -- be matched back to a CRM account (FR-10.2).
    tenant_ref     text,

    mrr       numeric(18,2) NOT NULL,
    currency  char(3) NOT NULL DEFAULT 'INR',
    -- The inputs that produced `mrr`, kept so a figure can be explained years
    -- later without knowing which price list was live at the time.
    rate_per_employee numeric(18,2),
    founding_partner  boolean NOT NULL DEFAULT false,

    start_date   date NOT NULL,
    renewal_date date NOT NULL,
    status       text NOT NULL DEFAULT 'active',

    custom_fields jsonb NOT NULL DEFAULT '{}',
    created_at timestamptz NOT NULL DEFAULT now(),
    created_by uuid,
    updated_at timestamptz NOT NULL DEFAULT now(),
    updated_by uuid,
    deleted_at timestamptz,

    CONSTRAINT chk_subscription_status
        CHECK (status IN ('trial', 'active', 'past_due', 'churned')),
    CONSTRAINT chk_subscription_employees CHECK (employee_count > 0),
    CONSTRAINT chk_subscription_dates CHECK (renewal_date > start_date)
);

-- The daily renewal sweep reads exactly this: active subscriptions whose
-- renewal date is 90 days out (FR-03.5).
CREATE INDEX idx_subscription_renewal
    ON subscription (tenant_id, renewal_date)
    WHERE deleted_at IS NULL AND status IN ('trial', 'active');

CREATE INDEX idx_subscription_account
    ON subscription (tenant_id, account_id)
    WHERE deleted_at IS NULL;

-- One live subscription per account. A second one is a renewal or an upsell,
-- which is an opportunity, not a second subscription row.
CREATE UNIQUE INDEX uq_subscription_active_account
    ON subscription (account_id)
    WHERE deleted_at IS NULL AND status IN ('trial', 'active');

-- ---------------------------------------------------------------------------
-- engagement — FR-03.6, the services counterpart of a subscription.
--
-- Minimal today: the 360 view needs a panel to render and the case-study
-- consent flag has to live somewhere. FR-03.6 is P1 and extends this.
-- ---------------------------------------------------------------------------
CREATE TABLE engagement (
    id         uuid PRIMARY KEY,
    tenant_id  uuid NOT NULL REFERENCES tenant (id),
    account_id uuid NOT NULL REFERENCES account (id),
    owner_id   uuid REFERENCES app_user (id),
    opportunity_id uuid,

    name       text NOT NULL,
    status     text NOT NULL DEFAULT 'active',
    start_date date,
    end_date   date,
    value      numeric(18,2),
    currency   char(3) NOT NULL DEFAULT 'INR',
    case_study_consent boolean NOT NULL DEFAULT false,

    created_at timestamptz NOT NULL DEFAULT now(),
    created_by uuid,
    updated_at timestamptz NOT NULL DEFAULT now(),
    updated_by uuid,
    deleted_at timestamptz,

    CONSTRAINT chk_engagement_status
        CHECK (status IN ('active', 'paused', 'complete', 'cancelled'))
);

CREATE INDEX idx_engagement_account
    ON engagement (tenant_id, account_id)
    WHERE deleted_at IS NULL;

-- ---------------------------------------------------------------------------
-- opportunity_contact_role — TAD 3.3 assigns this to `account`.
--
-- It answers "who at this company is on this deal, and in what role", which is
-- a contact question asked of a deal. The account module owns the write and
-- `pipeline` reads it through the public service, so neither module touches the
-- other's tables (ADR-03).
-- ---------------------------------------------------------------------------
CREATE TABLE opportunity_contact_role (
    id             uuid PRIMARY KEY,
    tenant_id      uuid NOT NULL REFERENCES tenant (id),
    opportunity_id uuid NOT NULL REFERENCES opportunity (id) ON DELETE CASCADE,
    contact_id     uuid NOT NULL REFERENCES contact (id) ON DELETE CASCADE,
    role           text NOT NULL,
    is_primary     boolean NOT NULL DEFAULT false,
    created_at     timestamptz NOT NULL DEFAULT now(),
    created_by     uuid
);

CREATE UNIQUE INDEX uq_opp_contact_role
    ON opportunity_contact_role (opportunity_id, contact_id);
CREATE INDEX idx_opp_contact_role_contact
    ON opportunity_contact_role (tenant_id, contact_id);

-- ---------------------------------------------------------------------------
-- RLS and grants, same shape as every other table.
-- ---------------------------------------------------------------------------
DO $$
DECLARE
    t text;
BEGIN
    FOREACH t IN ARRAY ARRAY[
        'account_share', 'contact_consent', 'subscription', 'engagement',
        'opportunity_contact_role'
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
    account_share, contact_consent, subscription, engagement,
    opportunity_contact_role
TO crm_app;
