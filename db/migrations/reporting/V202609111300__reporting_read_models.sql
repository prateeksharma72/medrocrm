-- ---------------------------------------------------------------------------
-- Reporting read models — FR-09.1, FR-09.2.
--
-- The brief asked for materialised views refreshed CONCURRENTLY. These are
-- tables instead, and the reason is tenancy, not taste:
--
--   1. A materialised view cannot carry row-level security. `crm_app` reading
--      one directly would read every tenant's rows.
--   2. REFRESH runs as the view's owner with no tenant scope. Every base table
--      is FORCE ROW LEVEL SECURITY and `crm_migrate` has no BYPASSRLS, so the
--      refresh would see zero rows and succeed — an inert read model, the exact
--      failure Day 4 found in every sweep.
--   3. The only way round both is a role with BYPASSRLS owning the views, and
--      CLAUDE.md is explicit that `crm_relay` is the one bounded exception.
--
-- So: ordinary tables with RLS, rebuilt per tenant inside that tenant's scope
-- (TenantDirectory + runAsSystem). Each tenant's rebuild is one transaction —
-- DELETE then INSERT — so a dashboard reads either the previous build or the
-- new one, never a half-built table. That is the property CONCURRENTLY exists
-- to provide.
--
-- The refresh SQL reads other modules' tables. That is what a reporting read
-- model is; it is read-only, and nothing outside `reporting` writes here.
-- ---------------------------------------------------------------------------

-- Lead cohort funnel: leads created on `day`, and how far that cohort has got.
CREATE TABLE report_lead_funnel_daily (
    tenant_id      uuid NOT NULL REFERENCES tenant (id),
    day            date NOT NULL,
    business_line  business_line,
    source_id      uuid,
    sub_source_id  uuid,
    owner_id       uuid,
    owner_team_id  uuid,
    territory_id   uuid,

    created_count     integer NOT NULL,
    contacted_count   integer NOT NULL,
    qualified_count   integer NOT NULL,
    converted_count   integer NOT NULL,
    unqualified_count integer NOT NULL,
    nurture_count     integer NOT NULL
);

CREATE INDEX idx_rpt_funnel_day   ON report_lead_funnel_daily (tenant_id, day);
CREATE INDEX idx_rpt_funnel_owner ON report_lead_funnel_daily (tenant_id, owner_id, day);

-- Deals. Open rows are bucketed by expected close; won and lost rows by the
-- day they closed. One table serves pipeline-by-line, weighted forecast, win
-- rate, win/loss by reason and competitor, coverage and territory performance.
CREATE TABLE report_pipeline_daily (
    tenant_id      uuid NOT NULL REFERENCES tenant (id),
    status         opp_status NOT NULL,
    day            date,
    pipeline_id    uuid NOT NULL,
    stage_id       uuid NOT NULL,
    business_line  business_line NOT NULL,
    owner_id       uuid,
    owner_team_id  uuid,
    territory_id   uuid,
    loss_reason_id uuid,
    competitor_id  uuid,
    source_id      uuid,

    deal_count       integer NOT NULL,
    amount_base      numeric(18,2) NOT NULL,
    weighted_base    numeric(18,2) NOT NULL,
    /** Sum of created→closed days for closed rows, so an average is exact. */
    cycle_days_total numeric(18,2) NOT NULL
);

CREATE INDEX idx_rpt_pipeline_status ON report_pipeline_daily (tenant_id, status, day);
CREATE INDEX idx_rpt_pipeline_owner  ON report_pipeline_daily (tenant_id, owner_id, status);

-- Human activity per rep per day. System entries are excluded: a stage change
-- logged by the platform is not a rep doing something.
CREATE TABLE report_activity_daily (
    tenant_id        uuid NOT NULL REFERENCES tenant (id),
    day              date NOT NULL,
    user_id          uuid NOT NULL,
    team_id          uuid,
    type             activity_type NOT NULL,
    activity_count   integer NOT NULL,
    duration_seconds bigint NOT NULL
);

CREATE INDEX idx_rpt_activity_user ON report_activity_daily (tenant_id, user_id, day);
CREATE INDEX idx_rpt_activity_day  ON report_activity_daily (tenant_id, day);

-- MRR movement per month (FR-09.2). Expansion and contraction come from the
-- audit log's MRR diffs, because `subscription` holds only the current value.
CREATE TABLE report_mrr_monthly (
    tenant_id       uuid NOT NULL REFERENCES tenant (id),
    month           date NOT NULL,
    plan            text NOT NULL,
    owner_id        uuid,
    owner_team_id   uuid,

    new_mrr         numeric(18,2) NOT NULL,
    expansion_mrr   numeric(18,2) NOT NULL,
    contraction_mrr numeric(18,2) NOT NULL,
    churned_mrr     numeric(18,2) NOT NULL,
    ending_mrr      numeric(18,2) NOT NULL,
    active_count    integer NOT NULL,
    trial_count     integer NOT NULL,
    churned_count   integer NOT NULL
);

CREATE INDEX idx_rpt_mrr_month ON report_mrr_monthly (tenant_id, month);

-- First-response SLA outcomes by the day the lead arrived.
CREATE TABLE report_sla_daily (
    tenant_id     uuid NOT NULL REFERENCES tenant (id),
    day           date NOT NULL,
    owner_id      uuid,
    owner_team_id uuid,
    source_id     uuid,
    territory_id  uuid,

    with_sla    integer NOT NULL,
    met         integer NOT NULL,
    breached    integer NOT NULL,
    pending     integer NOT NULL,
    first_touch_minutes_total numeric(18,2) NOT NULL,
    first_touch_count         integer NOT NULL
);

CREATE INDEX idx_rpt_sla_day ON report_sla_daily (tenant_id, day);

-- When each model was last rebuilt, per tenant. Dashboards show it: a number
-- with no "as of" is a number nobody can trust.
CREATE TABLE report_refresh (
    tenant_id    uuid NOT NULL REFERENCES tenant (id),
    model        text NOT NULL,
    refreshed_at timestamptz NOT NULL,
    row_count    integer NOT NULL,
    duration_ms  integer NOT NULL,

    PRIMARY KEY (tenant_id, model)
);

-- ---------------------------------------------------------------------------
-- RLS and grants.
-- ---------------------------------------------------------------------------
DO $$
DECLARE
    t text;
BEGIN
    FOREACH t IN ARRAY ARRAY[
        'report_lead_funnel_daily', 'report_pipeline_daily',
        'report_activity_daily', 'report_mrr_monthly', 'report_sla_daily',
        'report_refresh'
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

-- No UPDATE on the models: a rebuild replaces, it never patches.
GRANT SELECT, INSERT, DELETE ON
    report_lead_funnel_daily, report_pipeline_daily, report_activity_daily,
    report_mrr_monthly, report_sla_daily
TO crm_app;

GRANT SELECT, INSERT, UPDATE, DELETE ON report_refresh TO crm_app;
