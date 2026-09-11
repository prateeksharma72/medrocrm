-- Migration 0003 — admin: configuration that must never require a deployment.
--
-- FR-12.4 custom fields · FR-16.1 admin console subset
--
-- The organising principle is ADR-02 and the TAD's "configuration over code":
-- custom fields, picklists, business hours and FX rates are DATA. Adding a
-- field, a loss reason or a public holiday is an INSERT, not a release. That is
-- also why none of these become columns or enums — an admin-editable set stored
-- as a PostgreSQL enum would need a migration to extend, which is the exact
-- thing FR-16.1 forbids.

-- ---------------------------------------------------------------------------
-- custom_field_definition (FR-12.4)
--
-- Values live in each object's `custom_fields JSONB` column (ADR-02: no EAV,
-- no second datastore). This table is the schema for that JSONB: it drives
-- runtime validation on write, the filter DSL's `cf.<key>` handling, and the
-- per-role visibility that FR-12.4 requires.
--
-- `key` is what appears in the API as `cf.<key>`, so it is constrained to a
-- shape that is safe in a filter expression and a JSON path.
-- ---------------------------------------------------------------------------
CREATE TABLE custom_field_definition (
    id            uuid PRIMARY KEY,
    tenant_id     uuid NOT NULL REFERENCES tenant (id),
    object_type   text NOT NULL,
    key           text NOT NULL,
    label         text NOT NULL,
    field_type    text NOT NULL,
    required      boolean NOT NULL DEFAULT false,
    -- Type-specific rules: {"min":0,"max":100} for number, {"maxLength":255}
    -- for text, {"picklistId":"..."} for picklist/multi_picklist,
    -- {"objectType":"account"} for lookup. Validated by the app when the
    -- definition is created, so a malformed config cannot reach a write path.
    config        jsonb NOT NULL DEFAULT '{}',
    help_text     text,
    position      integer NOT NULL DEFAULT 0,
    active        boolean NOT NULL DEFAULT true,
    created_at    timestamptz NOT NULL DEFAULT now(),
    updated_at    timestamptz NOT NULL DEFAULT now(),
    created_by    uuid,
    updated_by    uuid,
    deleted_at    timestamptz,
    CONSTRAINT uq_custom_field_key UNIQUE (tenant_id, object_type, key),
    -- Safe as `cf.<key>` in the filter DSL and as a JSONB key: lowercase,
    -- digits and underscore, starting with a letter. Rejecting a dot or a
    -- colon here is what keeps the filter grammar unambiguous.
    CONSTRAINT chk_custom_field_key CHECK (key ~ '^[a-z][a-z0-9_]{0,62}$'),
    CONSTRAINT chk_custom_field_type CHECK (field_type IN (
        'text', 'number', 'currency', 'date', 'picklist',
        'multi_picklist', 'checkbox', 'url', 'lookup'
    ))
);

CREATE INDEX idx_custom_field_object
    ON custom_field_definition (tenant_id, object_type)
    WHERE deleted_at IS NULL AND active = true;

-- ---------------------------------------------------------------------------
-- picklist / picklist_value (TAD 3.1, FRD Appendix A)
--
-- The admin-editable half of the enum decision. Closed sets that never change
-- at runtime are PostgreSQL enums (business_line, lead_status); everything an
-- admin may extend — loss reason, industry, unqualified reason — is text plus
-- a row here, because adding a value must never be a migration (FR-16.1).
-- ---------------------------------------------------------------------------
CREATE TABLE picklist (
    id          uuid PRIMARY KEY,
    tenant_id   uuid NOT NULL REFERENCES tenant (id),
    -- Stable machine key: loss_reason, unqualified_reason, industry, ...
    key         text NOT NULL,
    label       text NOT NULL,
    -- A system picklist is referenced by name in code (loss_reason drives the
    -- Win/Loss report), so its key cannot be renamed or deleted. Its VALUES
    -- remain fully editable — that is the point.
    is_system   boolean NOT NULL DEFAULT false,
    created_at  timestamptz NOT NULL DEFAULT now(),
    updated_at  timestamptz NOT NULL DEFAULT now(),
    CONSTRAINT uq_picklist_key UNIQUE (tenant_id, key)
);

CREATE TABLE picklist_value (
    id          uuid PRIMARY KEY,
    tenant_id   uuid NOT NULL REFERENCES tenant (id),
    picklist_id uuid NOT NULL REFERENCES picklist (id) ON DELETE CASCADE,
    value       text NOT NULL,
    label       text NOT NULL,
    position    integer NOT NULL DEFAULT 0,
    -- Retiring a value must not rewrite history: existing records keep it,
    -- but it disappears from the picker. Deleting would orphan closed deals.
    active      boolean NOT NULL DEFAULT true,
    created_at  timestamptz NOT NULL DEFAULT now(),
    updated_at  timestamptz NOT NULL DEFAULT now(),
    CONSTRAINT uq_picklist_value UNIQUE (tenant_id, picklist_id, value)
);

CREATE INDEX idx_picklist_value_list
    ON picklist_value (tenant_id, picklist_id, position)
    WHERE active = true;

-- ---------------------------------------------------------------------------
-- business_hours / holiday (FR-02.8, FR-16.1)
--
-- Every SLA deadline is business-hour arithmetic in the territory's timezone
-- (Appendix B: India Mon–Sat 09:30–18:30 IST, UAE Mon–Fri 09:00–18:00 GST), so
-- the working week differs per territory and cannot be a constant.
--
-- Times are stored as local wall-clock `time` plus the territory's IANA zone,
-- deliberately NOT as timestamptz: "09:30 in Kolkata" is a rule that stays true
-- across a DST change, whereas a fixed instant would drift. TAD 3.1 puts the
-- arithmetic in the app for the same reason.
-- ---------------------------------------------------------------------------
CREATE TABLE business_hours (
    id           uuid PRIMARY KEY,
    tenant_id    uuid NOT NULL REFERENCES tenant (id),
    territory_id uuid NOT NULL REFERENCES territory (id) ON DELETE CASCADE,
    -- ISO-8601 day numbering: 1 = Monday ... 7 = Sunday.
    day_of_week  smallint NOT NULL,
    opens_at     time NOT NULL,
    closes_at    time NOT NULL,
    created_at   timestamptz NOT NULL DEFAULT now(),
    updated_at   timestamptz NOT NULL DEFAULT now(),
    CONSTRAINT uq_business_hours UNIQUE (tenant_id, territory_id, day_of_week),
    CONSTRAINT chk_business_hours_day CHECK (day_of_week BETWEEN 1 AND 7),
    CONSTRAINT chk_business_hours_order CHECK (closes_at > opens_at)
);

CREATE TABLE holiday (
    id           uuid PRIMARY KEY,
    tenant_id    uuid NOT NULL REFERENCES tenant (id),
    territory_id uuid NOT NULL REFERENCES territory (id) ON DELETE CASCADE,
    on_date      date NOT NULL,
    name         text NOT NULL,
    created_at   timestamptz NOT NULL DEFAULT now(),
    CONSTRAINT uq_holiday UNIQUE (tenant_id, territory_id, on_date)
);

CREATE INDEX idx_holiday_lookup ON holiday (tenant_id, territory_id, on_date);

-- ---------------------------------------------------------------------------
-- currency_rate (FR-04.2, TAD 3.1)
--
-- INR is the base. `amount_base` is computed at write time with the rate
-- snapshotted onto the record, so a later rate change never silently restates
-- a closed deal — this table is the source for that snapshot, not a live
-- lookup used at read time.
-- ---------------------------------------------------------------------------
CREATE TABLE currency_rate (
    id             uuid PRIMARY KEY,
    tenant_id      uuid NOT NULL REFERENCES tenant (id),
    currency       char(3) NOT NULL,
    -- Units of INR per one unit of `currency`. INR itself is always 1.
    rate_to_inr    numeric(18,6) NOT NULL,
    effective_from date NOT NULL,
    created_at     timestamptz NOT NULL DEFAULT now(),
    created_by     uuid,
    CONSTRAINT uq_currency_rate UNIQUE (tenant_id, currency, effective_from),
    CONSTRAINT chk_currency_rate_positive CHECK (rate_to_inr > 0)
);

CREATE INDEX idx_currency_rate_lookup
    ON currency_rate (tenant_id, currency, effective_from DESC);

-- ---------------------------------------------------------------------------
-- feature_flag (FR-16.3)
--
-- Present now because `/me` returns the capability map and its flags together,
-- and a flag that has to be added later would change that contract.
-- ---------------------------------------------------------------------------
CREATE TABLE feature_flag (
    id           uuid PRIMARY KEY,
    tenant_id    uuid NOT NULL REFERENCES tenant (id),
    key          text NOT NULL,
    description  text NOT NULL DEFAULT '',
    enabled      boolean NOT NULL DEFAULT false,
    -- Empty means "everyone, subject to `enabled`". Non-empty narrows it,
    -- which is what makes a staged rollout possible (FR-16.3).
    role_keys    text[] NOT NULL DEFAULT '{}',
    user_ids     uuid[] NOT NULL DEFAULT '{}',
    created_at   timestamptz NOT NULL DEFAULT now(),
    updated_at   timestamptz NOT NULL DEFAULT now(),
    CONSTRAINT uq_feature_flag_key UNIQUE (tenant_id, key)
);

-- ---------------------------------------------------------------------------
-- Row-level security and grants
-- ---------------------------------------------------------------------------
DO $$
DECLARE
    t text;
BEGIN
    FOREACH t IN ARRAY ARRAY[
        'custom_field_definition', 'picklist', 'picklist_value',
        'business_hours', 'holiday', 'currency_rate', 'feature_flag'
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
    custom_field_definition, picklist, picklist_value,
    business_hours, holiday, currency_rate, feature_flag
TO crm_app;
