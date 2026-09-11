-- Migration 0006 — lead (FR-02).
--
-- TAD Appendix A for `lead`, `lead_email`, `lead_source`, plus the tables
-- FR-02 needs that Appendix A names in TAD 3.3 but does not spell out:
-- lead_phone, scoring_rule, lead_score_history, assignment_rule, sla_policy,
-- sla_timer, tag, lead_tag, saved_view, web_form.
--
-- Forward-only, per the 0002 pattern: nothing here edits an earlier migration.
--
-- Two deliberate narrowings from Appendix A, both because the MVP scope cuts
-- the feature that needed the column (CLAUDE.md):
--
--   * No `utm_*` columns and no campaign table. FR-02.3's UTM capture is
--     DEFERRED, so a lead carries `source_id`, `sub_source_id` and a free-text
--     `campaign`. Adding UTM later is additive.
--   * No `enrichment` provenance flags. FR-02.10 (Apollo enrichment) is not in
--     this task; the column exists so the shape is right, but nothing writes
--     the per-field flags yet.

-- ---------------------------------------------------------------------------
-- lead_source — the two-level taxonomy (FR-02.3)
--
-- Self-referencing rather than two tables: a sub-source IS a source with a
-- parent, which keeps "report by either level" a single recursive query
-- instead of a union. `parent_id IS NULL` means top level.
-- ---------------------------------------------------------------------------
CREATE TABLE lead_source (
    id         uuid PRIMARY KEY,
    tenant_id  uuid NOT NULL REFERENCES tenant (id),
    parent_id  uuid REFERENCES lead_source (id),
    key        text NOT NULL,
    name       text NOT NULL,
    active     boolean NOT NULL DEFAULT true,
    -- A system source is referenced by code (the inbound webhook resolves
    -- `inbound_website`), so its key cannot be renamed. Admins still add
    -- sub-sources freely, which is what FR-02.3 asks for.
    is_system  boolean NOT NULL DEFAULT false,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    created_by uuid,
    updated_by uuid,
    CONSTRAINT uq_lead_source_key UNIQUE (tenant_id, key),
    -- One level of nesting only. FR-02.3 says two-level; allowing arbitrary
    -- depth would make "group by source and sub-source" ill-defined.
    CONSTRAINT chk_lead_source_depth CHECK (parent_id IS NULL OR parent_id <> id)
);

CREATE INDEX idx_lead_source_parent ON lead_source (tenant_id, parent_id);

-- ---------------------------------------------------------------------------
-- lead — TAD Appendix A
-- ---------------------------------------------------------------------------
CREATE TABLE lead (
    id            uuid PRIMARY KEY,
    tenant_id     uuid NOT NULL REFERENCES tenant (id),
    owner_id      uuid REFERENCES app_user (id),
    -- Denormalised from the owner so the record ACL predicate needs no join.
    -- A join to app_user on every list query is a correctness risk the first
    -- time someone forgets it (TAD 2.5).
    owner_team_id uuid REFERENCES team (id),
    territory_id  uuid REFERENCES territory (id),

    first_name     text,
    last_name      text,
    company        text,
    -- Normalised host, lower-cased, no www. The dedupe key (FR-02.4).
    company_domain text,
    website        text,
    linkedin_url   text,

    source_id     uuid NOT NULL REFERENCES lead_source (id),
    sub_source_id uuid REFERENCES lead_source (id),
    -- FR-02.3's UTM capture is DEFERRED; this is the single campaign field
    -- the MVP keeps.
    campaign      text,

    business_line    business_line NOT NULL,
    service_interest text[] NOT NULL DEFAULT '{}',

    status                lead_status NOT NULL DEFAULT 'new',
    unqualified_reason_id uuid REFERENCES picklist_value (id),
    nurture_until         date,

    score            smallint NOT NULL DEFAULT 0,
    score_icp        smallint NOT NULL DEFAULT 0,
    score_engagement smallint NOT NULL DEFAULT 0,
    score_breakdown  jsonb NOT NULL DEFAULT '{}',

    sla_policy_id      uuid,
    sla_due_at         timestamptz,
    sla_first_touch_at timestamptz,
    sla_breached_at    timestamptz,

    -- Qualification (FR-02.12). BANT is four text fields rather than one JSONB
    -- blob because the Qualified transition checks each individually, and a
    -- CHECK constraint cannot reach inside JSONB cheaply.
    budget        text,
    authority     text,
    need          text,
    timeline      text,
    icp_checklist jsonb NOT NULL DEFAULT '{}',
    pain_points   text,
    current_tool  text,
    tech_stack    text[] NOT NULL DEFAULT '{}',
    decision_date date,
    competitor    text,

    enrichment jsonb NOT NULL DEFAULT '{}',

    converted_at             timestamptz,
    converted_contact_id     uuid,
    converted_account_id     uuid,
    converted_opportunity_id uuid,
    -- Set on the LOSING record of a merge (FR-02.5): "losing record ID
    -- redirects to the survivor". Kept as a column rather than a redirect
    -- table so the lookup is the same row the caller already fetched.
    merged_into_id           uuid REFERENCES lead (id),

    custom_fields jsonb NOT NULL DEFAULT '{}',
    raw_payload   jsonb,

    search_vector tsvector GENERATED ALWAYS AS (
        to_tsvector('simple',
            coalesce(first_name, '') || ' ' ||
            coalesce(last_name, '')  || ' ' ||
            coalesce(company, ''))
    ) STORED,

    created_at timestamptz NOT NULL DEFAULT now(),
    created_by uuid,
    updated_at timestamptz NOT NULL DEFAULT now(),
    updated_by uuid,
    deleted_at timestamptz,

    -- FR-02.1: "name or company" is mandatory.
    CONSTRAINT chk_lead_identity
        CHECK (company IS NOT NULL OR last_name IS NOT NULL OR first_name IS NOT NULL),
    -- FR-02.6: Unqualified requires a reason, Nurture requires a revisit date.
    -- In the database as well as the app, because a bulk status change that
    -- bypassed the service would otherwise leave unreportable rows.
    CONSTRAINT chk_lead_unqualified
        CHECK (status <> 'unqualified' OR unqualified_reason_id IS NOT NULL),
    CONSTRAINT chk_lead_nurture
        CHECK (status <> 'nurture' OR nurture_until IS NOT NULL),
    CONSTRAINT chk_lead_score_range
        CHECK (score BETWEEN 0 AND 100)
);

-- The list-view index (FR-02.11, NFR-01).
--
-- Column order is the whole point. `created_at` follows `owner_id` IMMEDIATELY,
-- with no `status` between them, so PostgreSQL can walk the index in the
-- default sort order and stop at the page size. An earlier version had
-- (tenant_id, owner_id, status, created_at): because `status` varies within one
-- owner, that index could not supply the ordering, and My Leads planned as a
-- sequential scan over 25k rows plus a sort. An `EXPLAIN` assertion in the
-- performance suite now pins this.
--
-- The predicate carries both exclusions the list applies, so a partial index
-- this narrow covers the query exactly.
CREATE INDEX idx_lead_owner
    ON lead (tenant_id, owner_id, created_at DESC)
    WHERE deleted_at IS NULL AND merged_into_id IS NULL;

-- Status-filtered variants of the same list ("my open leads"), where the
-- equality on status makes it worth leading with.
CREATE INDEX idx_lead_owner_status
    ON lead (tenant_id, owner_id, status, created_at DESC)
    WHERE deleted_at IS NULL AND merged_into_id IS NULL;

-- The Unassigned view, and the assignment worker's queue.
CREATE INDEX idx_lead_unassigned
    ON lead (tenant_id, created_at DESC)
    WHERE owner_id IS NULL AND deleted_at IS NULL;

-- "SLA at risk": only leads still awaiting first touch have a live deadline,
-- so the partial index is a fraction of the table.
CREATE INDEX idx_lead_sla
    ON lead (tenant_id, sla_due_at)
    WHERE sla_first_touch_at IS NULL AND deleted_at IS NULL;

-- "Hot" (score >= threshold) and score-ordered lists.
CREATE INDEX idx_lead_score
    ON lead (tenant_id, score DESC, created_at DESC)
    WHERE deleted_at IS NULL;

-- By source, for FR-02.11 and the funnel report.
CREATE INDEX idx_lead_source_list
    ON lead (tenant_id, source_id, created_at DESC)
    WHERE deleted_at IS NULL;

-- Team-scoped reads (TAD 2.5): the Rep's ACL predicate is
-- `owner_id = me OR owner_team_id = my_team`.
CREATE INDEX idx_lead_team
    ON lead (tenant_id, owner_team_id, created_at DESC)
    WHERE deleted_at IS NULL;

-- Dedupe by company domain (FR-02.4).
CREATE INDEX idx_lead_domain
    ON lead (tenant_id, company_domain)
    WHERE deleted_at IS NULL AND company_domain IS NOT NULL;

-- Fuzzy name+company dedupe (FR-02.4). GIN trigram, because the query is a
-- similarity() scan and a btree cannot serve it.
CREATE INDEX idx_lead_company_trgm ON lead USING gin (company gin_trgm_ops);
CREATE INDEX idx_lead_name_trgm
    ON lead USING gin ((coalesce(first_name, '') || ' ' || coalesce(last_name, '')) gin_trgm_ops);

-- The self-referencing merge pointer.
--
-- PostgreSQL does NOT index a referencing column automatically, so without
-- this every DELETE of a lead scans the whole table looking for rows that
-- point at it. That is invisible on a small table and quadratic on a large
-- one — a bulk delete of 500 leads would scan the table 500 times.
CREATE INDEX idx_lead_merged_into
    ON lead (merged_into_id)
    WHERE merged_into_id IS NOT NULL;

CREATE INDEX idx_lead_search ON lead USING gin (search_vector);
CREATE INDEX idx_lead_cf ON lead USING gin (custom_fields jsonb_path_ops);

-- Nurture revisit (FR-02.6). The scheduler's only query.
CREATE INDEX idx_lead_nurture
    ON lead (tenant_id, nurture_until)
    WHERE status = 'nurture' AND deleted_at IS NULL;

-- ---------------------------------------------------------------------------
-- lead_email / lead_phone — FR-02.4
--
-- Child tables rather than arrays on `lead`, because the uniqueness that makes
-- dedupe work has to be enforced by an index and an array cannot carry one.
-- "Creating a lead with an existing email shows a duplicate warning" is only
-- reliable if the database can answer "does this email exist" in one probe.
-- ---------------------------------------------------------------------------
CREATE TABLE lead_email (
    lead_id    uuid NOT NULL REFERENCES lead (id) ON DELETE CASCADE,
    tenant_id  uuid NOT NULL REFERENCES tenant (id),
    email      citext NOT NULL,
    is_primary boolean NOT NULL DEFAULT false,
    valid      boolean NOT NULL DEFAULT true,
    created_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (lead_id, email)
);

-- Not UNIQUE across the tenant: FR-02.4 says a duplicate is *warned* about and
-- a manager may "Create anyway", so the database must allow the second row.
-- The uniqueness we do want is per lead, which the primary key already gives.
CREATE INDEX idx_lead_email_lookup ON lead_email (tenant_id, email);

CREATE TABLE lead_phone (
    lead_id    uuid NOT NULL REFERENCES lead (id) ON DELETE CASCADE,
    tenant_id  uuid NOT NULL REFERENCES tenant (id),
    -- Normalised to E.164 by libphonenumber-js before it reaches here, so
    -- +91 98765 43210 and 09876543210 are the same key (FR-02.4).
    e164       text NOT NULL,
    raw        text,
    is_primary boolean NOT NULL DEFAULT false,
    created_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (lead_id, e164)
);

CREATE INDEX idx_lead_phone_lookup ON lead_phone (tenant_id, e164);

-- ---------------------------------------------------------------------------
-- Scoring (FR-02.9)
--
-- Rules are rows so an admin edits them without a deployment. `condition` is a
-- small JSON object evaluated by an allow-listed interpreter (ADR-07) — never
-- eval, never a function body from the database.
-- ---------------------------------------------------------------------------
CREATE TABLE scoring_rule (
    id         uuid PRIMARY KEY,
    tenant_id  uuid NOT NULL REFERENCES tenant (id),
    -- icp | engagement — the two buckets of FRD Appendix B, each capped at 50.
    bucket     text NOT NULL,
    key        text NOT NULL,
    label      text NOT NULL,
    -- {"field":"employee_count","op":"between","value":[50,500]} or
    -- {"event":"email_reply"}
    condition  jsonb NOT NULL,
    points     smallint NOT NULL,
    -- Per-rule ceiling: "email open: +2 (cap 10)" (Appendix B).
    cap        smallint,
    position   integer NOT NULL DEFAULT 0,
    active     boolean NOT NULL DEFAULT true,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    created_by uuid,
    updated_by uuid,
    CONSTRAINT uq_scoring_rule_key UNIQUE (tenant_id, key),
    CONSTRAINT chk_scoring_bucket CHECK (bucket IN ('icp', 'engagement'))
);

CREATE INDEX idx_scoring_rule_active
    ON scoring_rule (tenant_id, bucket, position)
    WHERE active = true;

-- "Score history visible on the lead" (FR-02.9). Append-only; a score that
-- changed for a reason nobody can reconstruct is not a score anyone trusts.
CREATE TABLE lead_score_history (
    id         uuid PRIMARY KEY,
    tenant_id  uuid NOT NULL REFERENCES tenant (id),
    lead_id    uuid NOT NULL REFERENCES lead (id) ON DELETE CASCADE,
    score      smallint NOT NULL,
    score_icp  smallint NOT NULL,
    score_engagement smallint NOT NULL,
    breakdown  jsonb NOT NULL,
    -- What triggered the recompute: 'created' | 'engagement' | 'rules_changed'
    reason     text NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX idx_lead_score_history
    ON lead_score_history (tenant_id, lead_id, created_at DESC);

-- Engagement events that feed the engagement bucket. Written by the lead
-- module's EngagementRecorded consumer; the source of truth for "email open:
-- +2 (cap 10)" needing to know how many opens there were.
CREATE TABLE lead_engagement (
    id         uuid PRIMARY KEY,
    tenant_id  uuid NOT NULL REFERENCES tenant (id),
    lead_id    uuid NOT NULL REFERENCES lead (id) ON DELETE CASCADE,
    kind       text NOT NULL,
    occurred_at timestamptz NOT NULL DEFAULT now(),
    payload    jsonb NOT NULL DEFAULT '{}'
);

CREATE INDEX idx_lead_engagement_lead
    ON lead_engagement (tenant_id, lead_id, kind);

-- ---------------------------------------------------------------------------
-- Assignment (FR-02.7)
--
-- Ordered rules, first match wins. The simulator endpoint answers "which rule
-- would this lead hit" by running the same matcher against a sample.
-- ---------------------------------------------------------------------------
CREATE TABLE assignment_rule (
    id            uuid PRIMARY KEY,
    tenant_id     uuid NOT NULL REFERENCES tenant (id),
    name          text NOT NULL,
    position      integer NOT NULL,
    active        boolean NOT NULL DEFAULT true,
    -- Match criteria. NULL means "any".
    business_line business_line,
    territory_id  uuid REFERENCES territory (id),
    source_id     uuid REFERENCES lead_source (id),
    -- round_robin | fixed_user | fixed_team
    strategy      text NOT NULL,
    -- For fixed_user / the team a round robin draws from.
    target_user_id uuid REFERENCES app_user (id),
    target_team_id uuid REFERENCES team (id),
    -- FR-02.7 load cap: a rep at or above this many open leads is skipped.
    -- NULL means no cap.
    open_lead_cap integer,
    created_at    timestamptz NOT NULL DEFAULT now(),
    updated_at    timestamptz NOT NULL DEFAULT now(),
    created_by    uuid,
    updated_by    uuid,
    CONSTRAINT chk_assignment_strategy
        CHECK (strategy IN ('round_robin', 'fixed_user', 'fixed_team')),
    CONSTRAINT chk_assignment_target CHECK (
        (strategy = 'fixed_user' AND target_user_id IS NOT NULL) OR
        (strategy <> 'fixed_user')
    )
);

CREATE INDEX idx_assignment_rule_order
    ON assignment_rule (tenant_id, position)
    WHERE active = true;

-- The round-robin pool for a rule. Explicit membership rather than "everyone
-- in the team", so a rep can be taken out of the rotation without leaving the
-- team (holiday, ramp-up).
CREATE TABLE assignment_rule_target (
    rule_id   uuid NOT NULL REFERENCES assignment_rule (id) ON DELETE CASCADE,
    user_id   uuid NOT NULL REFERENCES app_user (id) ON DELETE CASCADE,
    tenant_id uuid NOT NULL REFERENCES tenant (id),
    position  integer NOT NULL DEFAULT 0,
    PRIMARY KEY (rule_id, user_id)
);

-- ---------------------------------------------------------------------------
-- SLA (FR-02.8)
-- ---------------------------------------------------------------------------
CREATE TABLE sla_policy (
    id             uuid PRIMARY KEY,
    tenant_id      uuid NOT NULL REFERENCES tenant (id),
    name           text NOT NULL,
    source_id      uuid REFERENCES lead_source (id),
    business_line  business_line,
    -- FRD Appendix B: inbound 2 h, trial 1 h, outbound none (NULL).
    first_touch_minutes integer,
    active         boolean NOT NULL DEFAULT true,
    position       integer NOT NULL DEFAULT 0,
    created_at     timestamptz NOT NULL DEFAULT now(),
    updated_at     timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX idx_sla_policy_order
    ON sla_policy (tenant_id, position)
    WHERE active = true;

-- The durable record behind the BullMQ delayed jobs (CLAUDE.md: "the table is
-- the durable record; the job is the trigger"). A Redis flush loses the jobs;
-- these rows let the scheduler rebuild them.
CREATE TABLE sla_timer (
    id         uuid PRIMARY KEY,
    tenant_id  uuid NOT NULL REFERENCES tenant (id),
    lead_id    uuid NOT NULL REFERENCES lead (id) ON DELETE CASCADE,
    -- warning (50% elapsed) | breach (100%)
    kind       text NOT NULL,
    fire_at    timestamptz NOT NULL,
    fired_at   timestamptz,
    -- Set when the owner logs an activity before the timer fires (FR-02.8).
    cancelled_at timestamptz,
    created_at timestamptz NOT NULL DEFAULT now(),
    CONSTRAINT uq_sla_timer UNIQUE (lead_id, kind),
    CONSTRAINT chk_sla_timer_kind CHECK (kind IN ('warning', 'breach'))
);

-- The scheduler's catch-up query after downtime (FR-08.3).
CREATE INDEX idx_sla_timer_pending
    ON sla_timer (fire_at)
    WHERE fired_at IS NULL AND cancelled_at IS NULL;

-- ---------------------------------------------------------------------------
-- Tags (FR-02.15 subset)
-- ---------------------------------------------------------------------------
CREATE TABLE tag (
    id         uuid PRIMARY KEY,
    tenant_id  uuid NOT NULL REFERENCES tenant (id),
    name       text NOT NULL,
    colour     text,
    created_at timestamptz NOT NULL DEFAULT now(),
    created_by uuid,
    CONSTRAINT uq_tag_name UNIQUE (tenant_id, name)
);

CREATE TABLE lead_tag (
    lead_id   uuid NOT NULL REFERENCES lead (id) ON DELETE CASCADE,
    tag_id    uuid NOT NULL REFERENCES tag (id) ON DELETE CASCADE,
    tenant_id uuid NOT NULL REFERENCES tenant (id),
    added_at  timestamptz NOT NULL DEFAULT now(),
    added_by  uuid,
    PRIMARY KEY (lead_id, tag_id)
);

-- Filtering a list by tag reads this direction.
CREATE INDEX idx_lead_tag_by_tag ON lead_tag (tenant_id, tag_id);

-- ---------------------------------------------------------------------------
-- Saved views (FR-02.11)
--
-- The view is the filter DSL string the list endpoint already understands
-- (TAD 2.9), so a saved view is storage, not a second query language.
-- ---------------------------------------------------------------------------
CREATE TABLE saved_view (
    id          uuid PRIMARY KEY,
    tenant_id   uuid NOT NULL REFERENCES tenant (id),
    object_type text NOT NULL,
    -- NULL for the built-in views every user gets.
    user_id     uuid REFERENCES app_user (id) ON DELETE CASCADE,
    key         text NOT NULL,
    name        text NOT NULL,
    filter      text,
    sort        text,
    is_system   boolean NOT NULL DEFAULT false,
    position    integer NOT NULL DEFAULT 0,
    created_at  timestamptz NOT NULL DEFAULT now(),
    updated_at  timestamptz NOT NULL DEFAULT now(),
    CONSTRAINT uq_saved_view UNIQUE (tenant_id, object_type, user_id, key)
);

CREATE INDEX idx_saved_view_user
    ON saved_view (tenant_id, object_type, user_id, position);

-- ---------------------------------------------------------------------------
-- web_form — the inbound webhook's credential (FR-02.2, FR-02.16 subset)
--
-- One key per form, so a leaked key is revoked without taking every other
-- integration down. Only the hash is stored, for the same reason a password
-- is: a database read must not yield a usable credential.
-- ---------------------------------------------------------------------------
CREATE TABLE web_form (
    id            uuid PRIMARY KEY,
    tenant_id     uuid NOT NULL REFERENCES tenant (id),
    name          text NOT NULL,
    key           text NOT NULL,
    api_key_hash  text NOT NULL,
    -- The lead this form's submissions are attributed to (FR-02.16: "the form
    -- name as sub-source").
    source_id     uuid NOT NULL REFERENCES lead_source (id),
    sub_source_id uuid REFERENCES lead_source (id),
    business_line business_line NOT NULL DEFAULT 'both',
    -- Per-form routing: when set, every lead from this form goes here and the
    -- assignment rules are skipped.
    owner_id      uuid REFERENCES app_user (id),
    -- The field name a bot fills in and a human never sees (FR-02.16).
    honeypot_field text NOT NULL DEFAULT 'company_website_2',
    active        boolean NOT NULL DEFAULT true,
    created_at    timestamptz NOT NULL DEFAULT now(),
    updated_at    timestamptz NOT NULL DEFAULT now(),
    CONSTRAINT uq_web_form_key UNIQUE (tenant_id, key),
    CONSTRAINT uq_web_form_api_key UNIQUE (api_key_hash)
);

-- ---------------------------------------------------------------------------
-- bulk_job — FR-02.14
--
-- "Bulk action on 500 records completes asynchronously with a progress
-- indicator and a result summary; partial failures listed." Progress has to
-- survive a worker restart, so it is a row and not BullMQ job state.
-- ---------------------------------------------------------------------------
CREATE TABLE bulk_job (
    id          uuid PRIMARY KEY,
    tenant_id   uuid NOT NULL REFERENCES tenant (id),
    object_type text NOT NULL,
    action      text NOT NULL,
    -- queued | running | completed | failed
    status      text NOT NULL DEFAULT 'queued',
    total       integer NOT NULL,
    succeeded   integer NOT NULL DEFAULT 0,
    failed      integer NOT NULL DEFAULT 0,
    -- [{id, reason}] — the "partial failures listed" half of the criterion.
    failures    jsonb NOT NULL DEFAULT '[]',
    params      jsonb NOT NULL DEFAULT '{}',
    requested_by uuid REFERENCES app_user (id),
    created_at  timestamptz NOT NULL DEFAULT now(),
    started_at  timestamptz,
    finished_at timestamptz,
    CONSTRAINT chk_bulk_job_status
        CHECK (status IN ('queued', 'running', 'completed', 'failed'))
);

CREATE INDEX idx_bulk_job_requester
    ON bulk_job (tenant_id, requested_by, created_at DESC);

-- ---------------------------------------------------------------------------
-- custom_field_mapping — FR-02.13
--
-- "Conversion ... copies custom fields per a mapping table." Explicit rather
-- than by-name, because a lead's `cf.employee_count` and an account's are
-- different definitions that happen to share a key.
-- ---------------------------------------------------------------------------
CREATE TABLE custom_field_mapping (
    id           uuid PRIMARY KEY,
    tenant_id    uuid NOT NULL REFERENCES tenant (id),
    from_object  text NOT NULL,
    from_key     text NOT NULL,
    to_object    text NOT NULL,
    to_key       text NOT NULL,
    created_at   timestamptz NOT NULL DEFAULT now(),
    CONSTRAINT uq_custom_field_mapping
        UNIQUE (tenant_id, from_object, from_key, to_object)
);

-- ---------------------------------------------------------------------------
-- stub_lead is gone.
--
-- It existed so the FR-01.4 IDOR tests had a table with ownership columns
-- before `lead` existed. Those tests now run against the real table, which is
-- the point: the ACL predicate is exercised against the rows it will actually
-- protect.
-- ---------------------------------------------------------------------------
DROP TABLE IF EXISTS stub_lead;

-- ---------------------------------------------------------------------------
-- Row-level security and grants
-- ---------------------------------------------------------------------------
DO $$
DECLARE
    t text;
BEGIN
    FOREACH t IN ARRAY ARRAY[
        'lead_source', 'lead', 'lead_email', 'lead_phone',
        'scoring_rule', 'lead_score_history', 'lead_engagement',
        'assignment_rule', 'assignment_rule_target',
        'sla_policy', 'sla_timer', 'tag', 'lead_tag',
        'saved_view', 'web_form', 'bulk_job', 'custom_field_mapping'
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
    lead_source, lead, lead_email, lead_phone,
    scoring_rule, lead_score_history, lead_engagement,
    assignment_rule, assignment_rule_target,
    sla_policy, sla_timer, tag, lead_tag,
    saved_view, web_form, bulk_job, custom_field_mapping
TO crm_app;
