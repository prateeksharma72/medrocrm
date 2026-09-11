-- Migration 0008 — opportunity (FR-04.2), minimal.
--
-- Built now for the same reason as `account`: FR-02.13 converts a lead into an
-- opportunity in a chosen pipeline, and the conversion needs somewhere to
-- write. This is the subset conversion needs plus the columns FR-04.2 names,
-- so the rest of FR-04 extends rather than rewrites.
--
-- Deliberately absent until FR-04 proper: line items, splits, stage history,
-- forecast snapshots, tender.

CREATE TABLE opportunity (
    id            uuid PRIMARY KEY,
    tenant_id     uuid NOT NULL REFERENCES tenant (id),
    owner_id      uuid NOT NULL REFERENCES app_user (id),
    owner_team_id uuid REFERENCES team (id),

    account_id         uuid NOT NULL REFERENCES account (id),
    primary_contact_id uuid REFERENCES contact (id),
    pipeline_id        uuid NOT NULL REFERENCES pipeline (id),
    stage_id           uuid NOT NULL REFERENCES stage (id),

    name     text NOT NULL,
    amount   numeric(18,2) NOT NULL DEFAULT 0,
    currency char(3) NOT NULL DEFAULT 'INR',
    -- Snapshotted at write time with the rate that applied then (TAD 3.1), so
    -- a later FX change never silently restates a closed deal.
    amount_base  numeric(18,2) NOT NULL DEFAULT 0,
    fx_rate      numeric(18,6),
    fx_rate_date date,

    probability       smallint NOT NULL DEFAULT 0,
    expected_close    date,
    forecast_category forecast_cat NOT NULL DEFAULT 'pipeline',
    deal_type         text NOT NULL DEFAULT 'new',
    business_line     business_line NOT NULL,
    status            opp_status NOT NULL DEFAULT 'open',

    next_step      text,
    next_step_date date,
    competitor     text,
    loss_reason_id uuid REFERENCES picklist_value (id),
    source_id      uuid REFERENCES lead_source (id),
    -- Where this deal came from, so the funnel can be walked backwards
    -- (FR-09.2) and the lead's timeline survives conversion (FR-02.13).
    converted_from_lead_id uuid REFERENCES lead (id),

    -- The qualification snapshot FR-02.12 requires to be "stored on the
    -- converted opportunity". A copy, not a join: the lead's BANT may be
    -- edited afterwards and the deal must keep what was true at conversion.
    qualification jsonb NOT NULL DEFAULT '{}',

    stage_entered_at timestamptz NOT NULL DEFAULT now(),
    last_activity_at timestamptz,
    won_at  timestamptz,
    lost_at timestamptz,

    custom_fields jsonb NOT NULL DEFAULT '{}',
    created_at timestamptz NOT NULL DEFAULT now(),
    created_by uuid,
    updated_at timestamptz NOT NULL DEFAULT now(),
    updated_by uuid,
    deleted_at timestamptz,

    CONSTRAINT chk_opp_lost
        CHECK (status <> 'lost' OR loss_reason_id IS NOT NULL)
);

CREATE INDEX idx_opp_board
    ON opportunity (tenant_id, pipeline_id, stage_id)
    INCLUDE (amount, expected_close, owner_id)
    WHERE deleted_at IS NULL AND status = 'open';

CREATE INDEX idx_opp_owner
    ON opportunity (tenant_id, owner_id, status, created_at DESC)
    WHERE deleted_at IS NULL;

CREATE INDEX idx_opp_forecast
    ON opportunity (tenant_id, expected_close, status)
    WHERE deleted_at IS NULL;

CREATE INDEX idx_opp_cf ON opportunity USING gin (custom_fields jsonb_path_ops);

-- The back-reference to the lead this deal came from.
--
-- Indexed for the same reason as lead.merged_into_id: a referencing column is
-- not indexed automatically, so deleting a lead would seq-scan every
-- opportunity to check the constraint. It also serves the funnel report, which
-- walks from a closed deal back to its originating lead (FR-09.2).
CREATE INDEX idx_opp_converted_from_lead
    ON opportunity (converted_from_lead_id)
    WHERE converted_from_lead_id IS NOT NULL;

-- Close the loop from the lead side: FR-02.13 sets these on the converted
-- lead, and they only become real foreign keys once the targets exist.
ALTER TABLE lead
    ADD CONSTRAINT fk_lead_converted_contact
        FOREIGN KEY (converted_contact_id) REFERENCES contact (id),
    ADD CONSTRAINT fk_lead_converted_account
        FOREIGN KEY (converted_account_id) REFERENCES account (id),
    ADD CONSTRAINT fk_lead_converted_opportunity
        FOREIGN KEY (converted_opportunity_id) REFERENCES opportunity (id);

ALTER TABLE opportunity ENABLE ROW LEVEL SECURITY;
ALTER TABLE opportunity FORCE ROW LEVEL SECURITY;
CREATE POLICY opportunity_tenant_isolation ON opportunity
    USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);

GRANT SELECT, INSERT, UPDATE, DELETE ON opportunity TO crm_app;
