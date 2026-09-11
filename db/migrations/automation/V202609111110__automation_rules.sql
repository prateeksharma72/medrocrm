-- Migration 0013 — simple automation rules (FR-08, MVP subset).
--
-- CLAUDE.md cuts the visual workflow builder. What is left is the part the
-- business actually asked for on day one: "when X happens to a lead matching Y,
-- do Z". So there is no expression language, no user-authored code and no
-- branching — a rule is a typed trigger, an equality filter and a typed action.
--
-- That constraint is what makes ADR-07 trivially satisfied here: there is
-- nothing to evaluate, only values to compare. When FR-08's builder is
-- scheduled, `automation_rule` gains a `definition jsonb` alongside these
-- columns rather than being replaced.

CREATE TABLE automation_rule (
    id        uuid PRIMARY KEY,
    tenant_id uuid NOT NULL REFERENCES tenant (id),

    name      text NOT NULL,
    position  integer NOT NULL DEFAULT 0,
    enabled   boolean NOT NULL DEFAULT true,

    -- A closed set. A trigger the code does not know how to fire is a rule
    -- that silently never runs, which is worse than a rule that cannot be
    -- saved.
    trigger   text NOT NULL,
    /** For `deal.idle`: how many days of silence count. */
    trigger_days integer,

    /**
     * Equality only, on a closed set of keys (source, sub_source,
     * business_line, territory, pipeline, stage). `{}` matches everything.
     * JSONB rather than columns because the key set grows with the objects
     * rules can fire on, and a migration per key would be absurd.
     */
    filters   jsonb NOT NULL DEFAULT '{}',

    action        text NOT NULL,
    /** Action arguments — the owner to assign, the playbook to apply, etc. */
    action_params jsonb NOT NULL DEFAULT '{}',

    is_system  boolean NOT NULL DEFAULT false,
    created_at timestamptz NOT NULL DEFAULT now(),
    created_by uuid,
    updated_at timestamptz NOT NULL DEFAULT now(),
    updated_by uuid,

    CONSTRAINT chk_automation_trigger CHECK (trigger IN (
        'lead.created', 'lead.assigned', 'lead.status_changed',
        'lead.sla_breached', 'lead.nurture_due',
        'deal.stage_changed', 'deal.idle',
        'subscription.renewal_due'
    )),
    CONSTRAINT chk_automation_action CHECK (action IN (
        'assign', 'apply_playbook', 'create_task', 'notify', 'set_field'
    )),
    -- `deal.idle` without a threshold would fire on every deal or on none,
    -- depending on how the null was read.
    CONSTRAINT chk_automation_idle_days
        CHECK (trigger <> 'deal.idle' OR trigger_days IS NOT NULL)
);

-- The evaluation order: enabled rules, by position. Matches the query exactly.
CREATE INDEX idx_automation_rule_order
    ON automation_rule (tenant_id, trigger, position)
    WHERE enabled = true;

-- ---------------------------------------------------------------------------
-- automation_execution — the log, and the idempotency key.
--
-- FR-08.3 wants an execution history with outcomes; ADR-03 needs the handler to
-- be safe to run twice. The unique index on (rule_id, event_id) does both jobs
-- at once: the log IS the guard, so there is no second place for the two to
-- disagree.
--
-- `processed_event` already stops a whole event being consumed twice by the
-- automation group, but it cannot stop a rule firing twice for an event that
-- legitimately arrives more than once — the renewal sweep republishes daily by
-- design (FR-03.5).
-- ---------------------------------------------------------------------------
CREATE TABLE automation_execution (
    id        uuid PRIMARY KEY,
    tenant_id uuid NOT NULL REFERENCES tenant (id),
    rule_id   uuid NOT NULL REFERENCES automation_rule (id) ON DELETE CASCADE,
    event_id  uuid NOT NULL,
    event_type text NOT NULL,

    /** The record the rule acted on. */
    related_type related_type,
    related_id   uuid,

    outcome   text NOT NULL,
    detail    jsonb NOT NULL DEFAULT '{}',
    ran_at    timestamptz NOT NULL DEFAULT now(),

    CONSTRAINT chk_automation_outcome
        CHECK (outcome IN ('applied', 'skipped_filter', 'skipped_duplicate', 'failed'))
);

CREATE UNIQUE INDEX uq_automation_execution
    ON automation_execution (rule_id, event_id);

CREATE INDEX idx_automation_execution_rule
    ON automation_execution (tenant_id, rule_id, ran_at DESC);

CREATE INDEX idx_automation_execution_record
    ON automation_execution (tenant_id, related_type, related_id, ran_at DESC);

ALTER TABLE automation_rule ENABLE ROW LEVEL SECURITY;
ALTER TABLE automation_rule FORCE ROW LEVEL SECURITY;
CREATE POLICY automation_rule_tenant_isolation ON automation_rule
    USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);

ALTER TABLE automation_execution ENABLE ROW LEVEL SECURITY;
ALTER TABLE automation_execution FORCE ROW LEVEL SECURITY;
CREATE POLICY automation_execution_tenant_isolation ON automation_execution
    USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);

GRANT SELECT, INSERT, UPDATE, DELETE ON automation_rule TO crm_app;
-- The execution log is append-only for the same reason audit_event is: it is
-- the evidence for "why did this lead get assigned to me", and evidence that
-- can be edited afterwards is not evidence.
GRANT SELECT, INSERT ON automation_execution TO crm_app;
