-- Migration 0004 — pipeline and stage configuration (FR-04.1).
--
-- Only the *configuration* half of the pipeline module. `opportunity` and its
-- history arrive with FR-04.2 and are not created here, because nothing yet
-- writes them and a table nobody writes is a guess about a shape we have not
-- had to satisfy.
--
-- These tables live in the pipeline module's migration folder rather than
-- admin's because TAD 3.3 assigns `pipeline` and `stage` to the pipeline
-- module. The admin console edits them through the pipeline module's public
-- service, not by reaching into its tables — which is the boundary rule
-- (ADR-01) applied to configuration as much as to behaviour.

CREATE TABLE pipeline (
    id            uuid PRIMARY KEY,
    tenant_id     uuid NOT NULL REFERENCES tenant (id),
    name          text NOT NULL,
    -- Stable machine key so seeds, reports and tests can name a pipeline
    -- without depending on a label an admin may rename.
    key           text NOT NULL,
    business_line business_line NOT NULL,
    position      integer NOT NULL DEFAULT 0,
    active        boolean NOT NULL DEFAULT true,
    created_at    timestamptz NOT NULL DEFAULT now(),
    updated_at    timestamptz NOT NULL DEFAULT now(),
    created_by    uuid,
    updated_by    uuid,
    deleted_at    timestamptz,
    CONSTRAINT uq_pipeline_key UNIQUE (tenant_id, key)
);

-- ---------------------------------------------------------------------------
-- stage
--
-- `required_fields` and `checklist` are what FR-04.3 enforces on a drag: a move
-- to a stage with unmet exit criteria is rejected with the missing items
-- listed. They are arrays/JSONB rather than child tables because they are only
-- ever read as a whole, with the stage, and never queried across stages.
--
-- `kind` is what derives opportunity.status (open/won/lost). Deriving it from
-- the stage rather than storing both is what stops the two disagreeing.
-- ---------------------------------------------------------------------------
CREATE TABLE stage (
    id              uuid PRIMARY KEY,
    tenant_id       uuid NOT NULL REFERENCES tenant (id),
    pipeline_id     uuid NOT NULL REFERENCES pipeline (id) ON DELETE CASCADE,
    name            text NOT NULL,
    key             text NOT NULL,
    position        integer NOT NULL,
    probability     smallint NOT NULL,
    kind            text NOT NULL DEFAULT 'open',
    required_fields text[] NOT NULL DEFAULT '{}',
    checklist       jsonb NOT NULL DEFAULT '[]',
    -- Days without activity before the deal is flagged as rotting (FR-04.4).
    -- Per stage because the FRD's thresholds differ by pipeline: 14 days for
    -- services, 7 for MedroWorks trial stages (Appendix B).
    stagnation_days integer,
    created_at      timestamptz NOT NULL DEFAULT now(),
    updated_at      timestamptz NOT NULL DEFAULT now(),
    deleted_at      timestamptz,
    CONSTRAINT uq_stage_key UNIQUE (tenant_id, pipeline_id, key),
    CONSTRAINT chk_stage_kind CHECK (kind IN ('open', 'won', 'lost')),
    CONSTRAINT chk_stage_probability CHECK (probability BETWEEN 0 AND 100)
);

-- Ordering the board. Not UNIQUE on (pipeline_id, position): reordering stages
-- would then need a temporary gap or a deferred constraint, and the ordering is
-- presentational — two stages sharing a position is ugly, not corrupt.
CREATE INDEX idx_stage_board
    ON stage (tenant_id, pipeline_id, position)
    WHERE deleted_at IS NULL;

DO $$
DECLARE
    t text;
BEGIN
    FOREACH t IN ARRAY ARRAY['pipeline', 'stage'] LOOP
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

GRANT SELECT, INSERT, UPDATE, DELETE ON pipeline, stage TO crm_app;
