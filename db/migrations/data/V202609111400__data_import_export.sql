-- ---------------------------------------------------------------------------
-- Import and export — FR-12.2, FR-12.3.
--
-- Files live in object storage; these tables hold the record of what happened
-- to each one. `import_row` is the per-row ledger that makes three things
-- possible: resuming a batch after a worker dies mid-chunk, writing the error
-- file, and rolling the batch back.
-- ---------------------------------------------------------------------------

CREATE TABLE import_mapping (
    id          uuid PRIMARY KEY,
    tenant_id   uuid NOT NULL REFERENCES tenant (id),
    object_type text NOT NULL,
    name        text NOT NULL,
    /** Target field → source column header. */
    mapping     jsonb NOT NULL,
    created_by  uuid,
    created_at  timestamptz NOT NULL DEFAULT now(),
    updated_at  timestamptz NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX uq_import_mapping_name ON import_mapping (tenant_id, object_type, name);

CREATE TABLE import_batch (
    id               uuid PRIMARY KEY,
    tenant_id        uuid NOT NULL REFERENCES tenant (id),
    object_type      text NOT NULL,
    filename         text NOT NULL,
    format           text NOT NULL,
    file_storage_key text NOT NULL,
    status           text NOT NULL DEFAULT 'uploaded',

    headers          jsonb NOT NULL,
    total_rows       integer NOT NULL,
    processed_rows   integer NOT NULL DEFAULT 0,

    mapping          jsonb,
    defaults         jsonb,
    dedupe_strategy  text,

    created_count    integer NOT NULL DEFAULT 0,
    updated_count    integer NOT NULL DEFAULT 0,
    merged_count     integer NOT NULL DEFAULT 0,
    skipped_count    integer NOT NULL DEFAULT 0,
    failed_count     integer NOT NULL DEFAULT 0,

    error_storage_key text,
    error            text,

    requested_by     uuid NOT NULL REFERENCES app_user (id),
    created_at       timestamptz NOT NULL DEFAULT now(),
    started_at       timestamptz,
    finished_at      timestamptz,
    rolled_back_at   timestamptz,
    rolled_back_by   uuid REFERENCES app_user (id),

    CONSTRAINT chk_import_object CHECK (object_type IN ('lead')),
    CONSTRAINT chk_import_format CHECK (format IN ('csv', 'xlsx')),
    CONSTRAINT chk_import_status CHECK (status IN
        ('uploaded', 'queued', 'running', 'completed', 'failed', 'rolled_back')),
    CONSTRAINT chk_import_strategy CHECK (dedupe_strategy IS NULL
        OR dedupe_strategy IN ('skip', 'update', 'merge'))
);

CREATE INDEX idx_import_batch_recent ON import_batch (tenant_id, created_at DESC);

CREATE TABLE import_row (
    tenant_id  uuid NOT NULL REFERENCES tenant (id),
    batch_id   uuid NOT NULL REFERENCES import_batch (id) ON DELETE CASCADE,
    row_number integer NOT NULL,
    outcome    text NOT NULL,
    record_id  uuid,
    errors     jsonb,
    /** For `updated`: the values the import overwrote, so rollback can restore them. */
    before     jsonb,

    PRIMARY KEY (batch_id, row_number),
    CONSTRAINT chk_import_row_outcome CHECK (outcome IN
        ('created', 'updated', 'merged', 'skipped', 'failed', 'rolled_back'))
);

CREATE INDEX idx_import_row_outcome ON import_row (batch_id, outcome);

CREATE TABLE export_job (
    id           uuid PRIMARY KEY,
    tenant_id    uuid NOT NULL REFERENCES tenant (id),
    object_type  text NOT NULL,
    columns      jsonb NOT NULL,
    filter       jsonb NOT NULL DEFAULT '{}',
    status       text NOT NULL DEFAULT 'queued',
    row_count    integer,
    /** FR-12.3: true when the requester's cap cut the export short. */
    capped       boolean NOT NULL DEFAULT false,
    storage_key  text,
    expires_at   timestamptz,
    error        text,
    requested_by uuid NOT NULL REFERENCES app_user (id),
    created_at   timestamptz NOT NULL DEFAULT now(),
    finished_at  timestamptz,

    CONSTRAINT chk_export_status CHECK (status IN ('queued', 'running', 'completed', 'failed'))
);

CREATE INDEX idx_export_job_user ON export_job (tenant_id, requested_by, created_at DESC);

DO $$
DECLARE
    t text;
BEGIN
    FOREACH t IN ARRAY ARRAY['import_mapping', 'import_batch', 'import_row', 'export_job'] LOOP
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

GRANT SELECT, INSERT, UPDATE, DELETE ON import_mapping TO crm_app;
-- Batches, rows and export jobs are a record of what happened: no DELETE.
GRANT SELECT, INSERT, UPDATE ON import_batch, import_row, export_job TO crm_app;
