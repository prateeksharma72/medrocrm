-- Migration 0011 — opportunities in full (FR-04.1–04.6, 04.8, 04.9, FR-09.5).
--
-- Migration 0008 built the subset lead conversion writes. This one adds stage
-- history, line items, splits, quotas, the close-gating columns and the trigger
-- that makes "a stage must belong to its pipeline" a database guarantee rather
-- than a convention.

-- ---------------------------------------------------------------------------
-- opportunity — the columns FR-04.5, 04.8 and 04.9 need.
-- ---------------------------------------------------------------------------
ALTER TABLE opportunity
    -- FR-04.5: Closed Won needs a signed document OR a PO number. Two columns
    -- and not one, because they are different evidence and reporting asks which.
    ADD COLUMN po_number           text,
    ADD COLUMN signed_document_id  uuid,
    -- FR-04.9. Generated at close and stored, not rendered on demand: it is a
    -- record of what was handed over, and re-deriving it later from a changed
    -- deal would quietly rewrite history.
    ADD COLUMN handoff_summary     jsonb,
    -- FR-04.8: with line items present, `amount` is derived and manual edits
    -- are refused. Removing the last line item unlocks it again.
    ADD COLUMN amount_locked       boolean NOT NULL DEFAULT false,
    -- FR-03.5: a renewal opportunity points back at the subscription that
    -- caused it, which is also how the "skip if one is already open" check
    -- finds it.
    ADD COLUMN subscription_id     uuid REFERENCES subscription (id),
    ADD COLUMN competitor_id       uuid,
    ADD COLUMN closed_by           uuid,
    -- FR-04.2 lets an owner override the stage's default probability and
    -- forecast category. The flags are what stop the next stage move from
    -- silently resetting a deliberate override back to the stage default.
    ADD COLUMN probability_overridden boolean NOT NULL DEFAULT false,
    ADD COLUMN forecast_overridden    boolean NOT NULL DEFAULT false;

-- FR-04.5, as a constraint rather than a service check alone. `chk_opp_lost`
-- already requires a loss reason; this adds the competitor half and the won
-- side. Both are deferred-safe: they only bite when status changes.
ALTER TABLE opportunity
    ADD CONSTRAINT chk_opp_lost_competitor
        CHECK (status <> 'lost' OR competitor_id IS NOT NULL OR competitor IS NOT NULL),
    ADD CONSTRAINT chk_opp_won_evidence
        CHECK (status <> 'won' OR signed_document_id IS NOT NULL OR po_number IS NOT NULL);

-- ---------------------------------------------------------------------------
-- The stage/pipeline trigger (FR-04.1).
--
-- `stage_id` and `pipeline_id` are separate columns, so nothing in the schema
-- stops a deal in the Services pipeline sitting at a MedroWorks stage — a board
-- query would then simply lose it. A composite foreign key would need a
-- redundant unique index on (id, pipeline_id) and would still not survive a
-- stage being re-parented; a trigger states the rule once and enforces it on
-- every write path, including a hand-run UPDATE in psql.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION opportunity_stage_in_pipeline()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
    owning_pipeline uuid;
BEGIN
    SELECT pipeline_id INTO owning_pipeline FROM stage WHERE id = NEW.stage_id;

    IF owning_pipeline IS NULL THEN
        RAISE EXCEPTION 'stage % does not exist', NEW.stage_id
            USING ERRCODE = 'foreign_key_violation';
    END IF;

    IF owning_pipeline <> NEW.pipeline_id THEN
        RAISE EXCEPTION
            'stage % belongs to pipeline %, not pipeline %',
            NEW.stage_id, owning_pipeline, NEW.pipeline_id
            USING ERRCODE = 'check_violation';
    END IF;

    RETURN NEW;
END;
$$;

CREATE TRIGGER trg_opportunity_stage_in_pipeline
    BEFORE INSERT OR UPDATE OF stage_id, pipeline_id ON opportunity
    FOR EACH ROW EXECUTE FUNCTION opportunity_stage_in_pipeline();

-- ---------------------------------------------------------------------------
-- competitor — FR-04.5 asks for the competitor on every loss, and a text
-- column makes "who do we lose to most" unanswerable (FR-09.2).
-- `opportunity.competitor` (text) stays for the write-in case.
-- ---------------------------------------------------------------------------
CREATE TABLE competitor (
    id         uuid PRIMARY KEY,
    tenant_id  uuid NOT NULL REFERENCES tenant (id),
    name       text NOT NULL,
    website    text,
    notes      text,
    active     boolean NOT NULL DEFAULT true,
    created_at timestamptz NOT NULL DEFAULT now(),
    created_by uuid,
    updated_at timestamptz NOT NULL DEFAULT now(),
    updated_by uuid
);

CREATE UNIQUE INDEX uq_competitor_name ON competitor (tenant_id, lower(name));

ALTER TABLE opportunity
    ADD CONSTRAINT fk_opp_competitor
        FOREIGN KEY (competitor_id) REFERENCES competitor (id);

CREATE INDEX idx_opp_competitor
    ON opportunity (tenant_id, competitor_id)
    WHERE competitor_id IS NOT NULL;

-- ---------------------------------------------------------------------------
-- product — minimal (FR-04.8). The quote module's price book (FR-07) extends
-- this; today it is what a line item points at.
-- ---------------------------------------------------------------------------
CREATE TABLE product (
    id         uuid PRIMARY KEY,
    tenant_id  uuid NOT NULL REFERENCES tenant (id),
    name       text NOT NULL,
    code       text,
    -- 'licence_month', 'day', 'hour', 'fixed' — how `rate` is quantified.
    unit       text NOT NULL DEFAULT 'fixed',
    rate       numeric(18,2) NOT NULL DEFAULT 0,
    currency   char(3) NOT NULL DEFAULT 'INR',
    business_line business_line,
    active     boolean NOT NULL DEFAULT true,
    created_at timestamptz NOT NULL DEFAULT now(),
    created_by uuid,
    updated_at timestamptz NOT NULL DEFAULT now(),
    updated_by uuid
);

CREATE UNIQUE INDEX uq_product_code
    ON product (tenant_id, code) WHERE code IS NOT NULL;

-- ---------------------------------------------------------------------------
-- opportunity_line_item — FR-04.8.
--
-- `line_total` is stored rather than generated so the quote module can discount
-- a line without the total fighting the column definition. The service is the
-- only writer and computes it in the same statement.
-- ---------------------------------------------------------------------------
CREATE TABLE opportunity_line_item (
    id             uuid PRIMARY KEY,
    tenant_id      uuid NOT NULL REFERENCES tenant (id),
    opportunity_id uuid NOT NULL REFERENCES opportunity (id) ON DELETE CASCADE,
    product_id     uuid REFERENCES product (id),

    description text NOT NULL,
    quantity    numeric(18,2) NOT NULL DEFAULT 1,
    unit_rate   numeric(18,2) NOT NULL DEFAULT 0,
    discount_pct numeric(5,2) NOT NULL DEFAULT 0,
    line_total  numeric(18,2) NOT NULL DEFAULT 0,
    position    integer NOT NULL DEFAULT 0,

    created_at timestamptz NOT NULL DEFAULT now(),
    created_by uuid,
    updated_at timestamptz NOT NULL DEFAULT now(),
    updated_by uuid,

    CONSTRAINT chk_line_item_quantity CHECK (quantity > 0),
    CONSTRAINT chk_line_item_discount CHECK (discount_pct >= 0 AND discount_pct <= 100)
);

CREATE INDEX idx_line_item_opportunity
    ON opportunity_line_item (opportunity_id, position);

-- ---------------------------------------------------------------------------
-- opportunity_split — FR-04.7 (P1). The table exists now because the handoff
-- summary and the forecast both have to decide whether to read it, and adding
-- it later would mean revisiting both.
-- ---------------------------------------------------------------------------
CREATE TABLE opportunity_split (
    id             uuid PRIMARY KEY,
    tenant_id      uuid NOT NULL REFERENCES tenant (id),
    opportunity_id uuid NOT NULL REFERENCES opportunity (id) ON DELETE CASCADE,
    user_id        uuid NOT NULL REFERENCES app_user (id),
    percent        numeric(5,2) NOT NULL,
    role           text NOT NULL DEFAULT 'sales',
    created_at     timestamptz NOT NULL DEFAULT now(),
    created_by     uuid,

    CONSTRAINT chk_split_percent CHECK (percent > 0 AND percent <= 100)
);

CREATE UNIQUE INDEX uq_split_user ON opportunity_split (opportunity_id, user_id);

-- ---------------------------------------------------------------------------
-- opportunity_stage_history — FR-04.3/04.4, and the input to every velocity
-- report (FR-09.2).
--
-- One row per move, with the time spent in the stage being left. Computing that
-- at write time costs nothing and saves every reader a window function.
-- ---------------------------------------------------------------------------
CREATE TABLE opportunity_stage_history (
    id             uuid PRIMARY KEY,
    tenant_id      uuid NOT NULL REFERENCES tenant (id),
    opportunity_id uuid NOT NULL REFERENCES opportunity (id) ON DELETE CASCADE,
    from_stage_id  uuid REFERENCES stage (id),
    to_stage_id    uuid NOT NULL REFERENCES stage (id),
    -- Hours, not days: a deal can cross three stages in an afternoon and a day
    -- resolution would record all of them as zero.
    hours_in_from_stage numeric(12,2),
    changed_at timestamptz NOT NULL DEFAULT now(),
    changed_by uuid
);

CREATE INDEX idx_stage_history_opportunity
    ON opportunity_stage_history (opportunity_id, changed_at DESC);
CREATE INDEX idx_stage_history_stage
    ON opportunity_stage_history (tenant_id, to_stage_id, changed_at DESC);

-- ---------------------------------------------------------------------------
-- quota — FR-09.5.
--
-- Per rep OR per team, per period. Attainment is never stored: it is the sum of
-- closed-won `amount_base` in the window, and a stored copy would be wrong
-- between the close and whatever job refreshed it.
-- ---------------------------------------------------------------------------
CREATE TABLE quota (
    id         uuid PRIMARY KEY,
    tenant_id  uuid NOT NULL REFERENCES tenant (id),
    user_id    uuid REFERENCES app_user (id),
    team_id    uuid REFERENCES team (id),
    pipeline_id uuid REFERENCES pipeline (id),

    period_start date NOT NULL,
    period_end   date NOT NULL,
    -- Always INR, because attainment compares against amount_base and a quota
    -- in a second currency would need an FX rate per comparison.
    target_amount_base numeric(18,2) NOT NULL,
    -- 'revenue' today. FRD open question Q9 asks whether SDRs are quota'd on
    -- meetings instead; the column exists so that answer is a row, not a
    -- migration.
    metric text NOT NULL DEFAULT 'revenue',

    created_at timestamptz NOT NULL DEFAULT now(),
    created_by uuid,
    updated_at timestamptz NOT NULL DEFAULT now(),
    updated_by uuid,

    CONSTRAINT chk_quota_target CHECK (target_amount_base > 0),
    CONSTRAINT chk_quota_period CHECK (period_end >= period_start),
    CONSTRAINT chk_quota_metric CHECK (metric IN ('revenue', 'meetings')),
    CONSTRAINT chk_quota_holder CHECK ((user_id IS NULL) <> (team_id IS NULL))
);

CREATE UNIQUE INDEX uq_quota_user
    ON quota (tenant_id, user_id, period_start, metric) WHERE user_id IS NOT NULL;
CREATE UNIQUE INDEX uq_quota_team
    ON quota (tenant_id, team_id, period_start, metric) WHERE team_id IS NOT NULL;

-- ---------------------------------------------------------------------------
-- Indexes for the board, the stale list and attainment.
--
-- `idx_opp_board` from 0008 covered (tenant, pipeline, stage) INCLUDE (amount,
-- expected_close, owner_id) — but the board's per-stage total is over
-- amount_base and the card shows the name and probability, so every row still
-- went to the heap. Replacing it with a covering index is what keeps the board
-- an index-only scan at 20k open deals (FR-04.3, NFR-01).
--
-- Dropping and recreating an index is not a rewrite and is safe to do forward.
-- ---------------------------------------------------------------------------
DROP INDEX idx_opp_board;

CREATE INDEX idx_opp_board
    ON opportunity (tenant_id, pipeline_id, stage_id, created_at DESC)
    INCLUDE (id, name, amount, amount_base, currency, probability,
             expected_close, owner_id, forecast_category, last_activity_at)
    WHERE deleted_at IS NULL AND status = 'open';

-- FR-04.4's Stale Deals list: open deals ordered by how long they have been
-- silent.
--
-- On the EXPRESSION, not on `last_activity_at`. A deal nobody has touched since
-- it arrived has no last activity at all, and those are the ones the list most
-- needs to surface — so the query orders by
-- `coalesce(last_activity_at, stage_entered_at)`, and an index on the bare
-- column could not serve that ordering at all.
CREATE INDEX idx_opp_stale
    ON opportunity (tenant_id, (coalesce(last_activity_at, stage_entered_at)))
    WHERE deleted_at IS NULL AND status = 'open';

-- FR-09.5 attainment: closed-won amount_base in a date window, by owner.
CREATE INDEX idx_opp_attainment
    ON opportunity (tenant_id, status, won_at)
    INCLUDE (owner_id, owner_team_id, amount_base, pipeline_id)
    WHERE deleted_at IS NULL AND status = 'won';

CREATE INDEX idx_opp_subscription
    ON opportunity (tenant_id, subscription_id, status)
    WHERE subscription_id IS NOT NULL AND deleted_at IS NULL;

-- ---------------------------------------------------------------------------
-- RLS and grants.
-- ---------------------------------------------------------------------------
DO $$
DECLARE
    t text;
BEGIN
    FOREACH t IN ARRAY ARRAY[
        'competitor', 'product', 'opportunity_line_item', 'opportunity_split',
        'opportunity_stage_history', 'quota'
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
    competitor, product, opportunity_line_item, opportunity_split, quota
TO crm_app;

-- Stage history is append-only for the same reason audit_event is: it is the
-- evidence behind every velocity and conversion number, and a stage move that
-- can be rewritten afterwards is not evidence. Deleting the opportunity
-- cascades, which is the one legitimate removal.
GRANT SELECT, INSERT ON opportunity_stage_history TO crm_app;
