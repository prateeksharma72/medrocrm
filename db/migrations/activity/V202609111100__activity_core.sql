-- Migration 0012 — activities, tasks, notes, attachments, playbooks (FR-05).
--
-- The timeline is the highest-volume table in the system (NFR-01 sizes it at
-- 10M activities), and it is the one every other object's detail page reads.
-- Everything below follows from those two facts.

-- ---------------------------------------------------------------------------
-- activity — monthly range partitions on occurred_at (TAD 3.1).
--
-- Partitioned, unlike `lead`, because the access pattern is overwhelmingly
-- "the last few weeks of one record" and retention eventually drops whole
-- months. A partitioned index keeps the hot months small enough to stay in
-- cache, and dropping a partition is instant where a DELETE of ten million
-- rows is a maintenance window.
--
-- The partition key has to be in the primary key, hence (id, occurred_at).
-- ---------------------------------------------------------------------------
CREATE TYPE activity_type AS ENUM (
    'call', 'meeting', 'demo', 'note', 'email', 'whatsapp', 'task', 'system'
);

CREATE TABLE activity (
    id          uuid NOT NULL,
    tenant_id   uuid NOT NULL REFERENCES tenant (id),
    type        activity_type NOT NULL,

    -- The primary record this hangs off. `related_type` is the enum the
    -- foundation already defines (lead | contact | account | opportunity);
    -- there is no FK, because it would have to be four nullable columns and a
    -- CHECK, and the timeline query would then need four LEFT JOINs.
    related_type related_type NOT NULL,
    related_id   uuid NOT NULL,

    subject     text,
    body        text,
    -- FR-05.1: "system-generated entries are visually distinct". A column and
    -- not a type, because a system entry still has a type — a stage change is
    -- a `system` activity, but an auto-logged call would not be.
    is_system   boolean NOT NULL DEFAULT false,

    -- FR-05.2 call fields. On `activity` rather than a side table: every call
    -- has them, none of them is large, and a join on the timeline's hot path
    -- would cost more than the nulls do.
    outcome     text,
    duration_seconds integer,
    direction   text,

    -- Who did it. NULL for a system entry, which is exactly what makes an
    -- ActivityLogged event not count as an SLA first touch (FR-02.8).
    user_id     uuid REFERENCES app_user (id),

    -- The event that produced a system entry, so a redelivery can be refused
    -- and a timeline row can be traced back to its cause.
    source_event_id uuid,

    metadata    jsonb NOT NULL DEFAULT '{}',
    occurred_at timestamptz NOT NULL DEFAULT now(),
    created_at  timestamptz NOT NULL DEFAULT now(),
    created_by  uuid,
    updated_at  timestamptz NOT NULL DEFAULT now(),
    updated_by  uuid,
    deleted_at  timestamptz,

    PRIMARY KEY (id, occurred_at),

    CONSTRAINT chk_activity_direction
        CHECK (direction IS NULL OR direction IN ('inbound', 'outbound')),
    CONSTRAINT chk_activity_duration
        CHECK (duration_seconds IS NULL OR duration_seconds >= 0)
) PARTITION BY RANGE (occurred_at);

-- The timeline query, exactly: one record, newest first, 50 a page.
-- `occurred_at DESC` inside the partition means the page is the leading edge of
-- the index rather than a sort of everything the predicate matched.
CREATE INDEX idx_activity_timeline
    ON activity (tenant_id, related_type, related_id, occurred_at DESC)
    WHERE deleted_at IS NULL;

-- FR-05.1's "filter by type and user" — a second index rather than widening
-- the first, because adding `type` between the equality columns and the sort
-- column would stop the unfiltered timeline using it. That exact mistake cost
-- us the My Leads list in FR-02.11.
CREATE INDEX idx_activity_timeline_type
    ON activity (tenant_id, related_type, related_id, type, occurred_at DESC)
    WHERE deleted_at IS NULL;

CREATE INDEX idx_activity_user
    ON activity (tenant_id, user_id, occurred_at DESC)
    WHERE deleted_at IS NULL;

-- Idempotency for the system writer: one activity per (event, related record).
-- Partial, because only system entries carry a source event.
CREATE UNIQUE INDEX uq_activity_source_event
    ON activity (source_event_id, related_id, occurred_at)
    WHERE source_event_id IS NOT NULL;

-- ---------------------------------------------------------------------------
-- activity_link — the secondary records an activity also belongs to.
--
-- A call with a contact is also a call about their account and, often, about
-- one deal. The primary link stays on `activity` because the timeline reads it
-- on every row; the extras live here so the account timeline can include a call
-- logged against a contact without duplicating the row.
-- ---------------------------------------------------------------------------
CREATE TABLE activity_link (
    activity_id   uuid NOT NULL,
    activity_at   timestamptz NOT NULL,
    tenant_id     uuid NOT NULL REFERENCES tenant (id),
    related_type  related_type NOT NULL,
    related_id    uuid NOT NULL,
    created_at    timestamptz NOT NULL DEFAULT now(),

    PRIMARY KEY (activity_id, activity_at, related_type, related_id),
    FOREIGN KEY (activity_id, activity_at)
        REFERENCES activity (id, occurred_at) ON DELETE CASCADE
);

CREATE INDEX idx_activity_link_target
    ON activity_link (tenant_id, related_type, related_id, activity_at DESC);

-- ---------------------------------------------------------------------------
-- task — FR-05.4.
--
-- Not partitioned: tasks are low-volume, long-lived and queried by assignee and
-- due date rather than by month. Partitioning would make "My Tasks" scan every
-- partition.
-- ---------------------------------------------------------------------------
CREATE TABLE task (
    id          uuid PRIMARY KEY,
    tenant_id   uuid NOT NULL REFERENCES tenant (id),

    title       text NOT NULL,
    description text,
    type        text NOT NULL DEFAULT 'follow_up',
    priority    text NOT NULL DEFAULT 'normal',
    status      text NOT NULL DEFAULT 'open',

    assignee_id uuid NOT NULL REFERENCES app_user (id),
    assignee_team_id uuid REFERENCES team (id),

    related_type related_type,
    related_id   uuid,

    due_at      timestamptz,
    completed_at timestamptz,
    -- The activity that completed it (FR-05.4: "complete with activity in one
    -- call"), so the timeline and the task agree on what happened.
    completion_activity_id uuid,

    -- FR-05.4 recurrence, as an RRULE subset: FREQ=DAILY|WEEKLY|MONTHLY plus
    -- INTERVAL and COUNT. Stored as text so a fuller RRULE is a parser change
    -- rather than a migration.
    recurrence   text,
    recurrence_parent_id uuid REFERENCES task (id),

    -- Which playbook step produced this, when one did (FR-05.5).
    playbook_step_id uuid,

    created_at timestamptz NOT NULL DEFAULT now(),
    created_by uuid,
    updated_at timestamptz NOT NULL DEFAULT now(),
    updated_by uuid,
    deleted_at timestamptz,

    CONSTRAINT chk_task_status
        CHECK (status IN ('open', 'in_progress', 'completed', 'cancelled')),
    CONSTRAINT chk_task_priority
        CHECK (priority IN ('low', 'normal', 'high', 'urgent')),
    CONSTRAINT chk_task_related
        CHECK ((related_type IS NULL) = (related_id IS NULL)),
    -- A completed task has a completion time, and an open one does not. The
    -- pair drifting apart is what makes "overdue" wrong.
    CONSTRAINT chk_task_completed
        CHECK ((status = 'completed') = (completed_at IS NOT NULL))
);

-- My Tasks, ordered by due date, with overdue first. The partial predicate
-- matches the query: a completed task is not on anybody's list.
CREATE INDEX idx_task_mine
    ON task (tenant_id, assignee_id, due_at NULLS LAST)
    WHERE deleted_at IS NULL AND status IN ('open', 'in_progress');

CREATE INDEX idx_task_related
    ON task (tenant_id, related_type, related_id)
    WHERE deleted_at IS NULL;

-- The reminder sweep and the overdue count both read this.
CREATE INDEX idx_task_due
    ON task (tenant_id, due_at)
    WHERE deleted_at IS NULL AND status IN ('open', 'in_progress');

CREATE INDEX idx_task_recurrence_parent
    ON task (recurrence_parent_id) WHERE recurrence_parent_id IS NOT NULL;

-- ---------------------------------------------------------------------------
-- task_reminder — FR-05.4 "reminders".
--
-- The durable record; the BullMQ delayed job is only the trigger (CLAUDE.md's
-- scheduler rule). A Redis flush loses the jobs and the sweep rebuilds them
-- from these rows.
-- ---------------------------------------------------------------------------
CREATE TABLE task_reminder (
    id        uuid PRIMARY KEY,
    tenant_id uuid NOT NULL REFERENCES tenant (id),
    task_id   uuid NOT NULL REFERENCES task (id) ON DELETE CASCADE,
    remind_at timestamptz NOT NULL,
    channel   text NOT NULL DEFAULT 'in_app',
    fired_at  timestamptz,
    created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX idx_task_reminder_due
    ON task_reminder (remind_at)
    WHERE fired_at IS NULL;

-- ---------------------------------------------------------------------------
-- playbook / playbook_step — FR-05.5.
--
-- Steps carry a relative offset in DAYS rather than an absolute date: a
-- playbook applied today and one applied next month must produce the same
-- shape. The offset is resolved against the assignee's business hours at apply
-- time (FR-02.8's calendar), so a "day 2" task never lands on a Sunday.
-- ---------------------------------------------------------------------------
CREATE TABLE playbook (
    id          uuid PRIMARY KEY,
    tenant_id   uuid NOT NULL REFERENCES tenant (id),
    key         text NOT NULL,
    name        text NOT NULL,
    description text,
    -- Which object a playbook may be applied to.
    applies_to  related_type NOT NULL DEFAULT 'lead',
    business_line business_line,
    active      boolean NOT NULL DEFAULT true,
    is_system   boolean NOT NULL DEFAULT false,
    created_at  timestamptz NOT NULL DEFAULT now(),
    created_by  uuid,
    updated_at  timestamptz NOT NULL DEFAULT now(),
    updated_by  uuid
);

CREATE UNIQUE INDEX uq_playbook_key ON playbook (tenant_id, key);

CREATE TABLE playbook_step (
    id          uuid PRIMARY KEY,
    tenant_id   uuid NOT NULL REFERENCES tenant (id),
    playbook_id uuid NOT NULL REFERENCES playbook (id) ON DELETE CASCADE,
    position    integer NOT NULL,
    title       text NOT NULL,
    description text,
    task_type   text NOT NULL DEFAULT 'follow_up',
    priority    text NOT NULL DEFAULT 'normal',
    /** Business days after the playbook is applied. 0 means "today". */
    offset_days integer NOT NULL DEFAULT 0,
    created_at  timestamptz NOT NULL DEFAULT now(),
    updated_at  timestamptz NOT NULL DEFAULT now(),

    CONSTRAINT chk_playbook_step_offset CHECK (offset_days >= 0)
);

CREATE UNIQUE INDEX uq_playbook_step_position
    ON playbook_step (playbook_id, position);

ALTER TABLE task
    ADD CONSTRAINT fk_task_playbook_step
        FOREIGN KEY (playbook_step_id) REFERENCES playbook_step (id);

CREATE INDEX idx_task_playbook_step
    ON task (playbook_step_id) WHERE playbook_step_id IS NOT NULL;

-- A playbook applied twice to the same record would duplicate every task.
CREATE TABLE playbook_application (
    id           uuid PRIMARY KEY,
    tenant_id    uuid NOT NULL REFERENCES tenant (id),
    playbook_id  uuid NOT NULL REFERENCES playbook (id),
    related_type related_type NOT NULL,
    related_id   uuid NOT NULL,
    applied_at   timestamptz NOT NULL DEFAULT now(),
    applied_by   uuid,
    tasks_created integer NOT NULL DEFAULT 0
);

CREATE UNIQUE INDEX uq_playbook_application
    ON playbook_application (playbook_id, related_type, related_id);

-- ---------------------------------------------------------------------------
-- note / note_mention — FR-05.3.
--
-- A note is an activity (it appears on the timeline) AND a record of its own
-- (it can be pinned and edited). The `activity` row is the timeline entry; this
-- table holds what the timeline does not need on every row.
-- ---------------------------------------------------------------------------
CREATE TABLE note (
    id          uuid PRIMARY KEY,
    tenant_id   uuid NOT NULL REFERENCES tenant (id),
    activity_id uuid NOT NULL,
    activity_at timestamptz NOT NULL,

    related_type related_type NOT NULL,
    related_id   uuid NOT NULL,

    -- Sanitised HTML. The raw input never reaches this column: DOMPurify runs
    -- on the server, because a client-side sanitiser protects only the client
    -- that ran it and this body is rendered for everyone else.
    body_html   text NOT NULL,
    pinned      boolean NOT NULL DEFAULT false,

    created_at  timestamptz NOT NULL DEFAULT now(),
    created_by  uuid,
    updated_at  timestamptz NOT NULL DEFAULT now(),
    updated_by  uuid,
    deleted_at  timestamptz,

    FOREIGN KEY (activity_id, activity_at)
        REFERENCES activity (id, occurred_at) ON DELETE CASCADE
);

CREATE INDEX idx_note_related
    ON note (tenant_id, related_type, related_id, pinned DESC, created_at DESC)
    WHERE deleted_at IS NULL;

CREATE TABLE note_mention (
    note_id   uuid NOT NULL REFERENCES note (id) ON DELETE CASCADE,
    tenant_id uuid NOT NULL REFERENCES tenant (id),
    user_id   uuid NOT NULL REFERENCES app_user (id),
    created_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (note_id, user_id)
);

CREATE INDEX idx_note_mention_user ON note_mention (tenant_id, user_id);

-- ---------------------------------------------------------------------------
-- attachment / attachment_link — FR-05.3, FR-15.
--
-- The row is the metadata; the bytes live in S3 (MinIO locally). `storage_key`
-- is what the adapter signs, and it is never derived from user input — a
-- filename that travelled into a key would be a path-traversal bug in the
-- bucket.
-- ---------------------------------------------------------------------------
CREATE TABLE attachment (
    id           uuid PRIMARY KEY,
    tenant_id    uuid NOT NULL REFERENCES tenant (id),
    storage_key  text NOT NULL,
    filename     text NOT NULL,
    content_type text NOT NULL,
    size_bytes   bigint NOT NULL,
    checksum     text,
    uploaded_by  uuid REFERENCES app_user (id),
    created_at   timestamptz NOT NULL DEFAULT now(),
    deleted_at   timestamptz,

    CONSTRAINT chk_attachment_size
        CHECK (size_bytes > 0 AND size_bytes <= 26214400)  -- 25 MiB
);

CREATE UNIQUE INDEX uq_attachment_key ON attachment (storage_key);

CREATE TABLE attachment_link (
    attachment_id uuid NOT NULL REFERENCES attachment (id) ON DELETE CASCADE,
    tenant_id     uuid NOT NULL REFERENCES tenant (id),
    related_type  related_type NOT NULL,
    related_id    uuid NOT NULL,
    created_at    timestamptz NOT NULL DEFAULT now(),
    created_by    uuid,
    PRIMARY KEY (attachment_id, related_type, related_id)
);

CREATE INDEX idx_attachment_link_target
    ON attachment_link (tenant_id, related_type, related_id);

-- ---------------------------------------------------------------------------
-- Initial partitions.
--
-- The current month plus three ahead, which is what the maintenance job also
-- keeps. A fresh database must be able to accept a write immediately: an INSERT
-- with no matching partition is an error, and that must not be how a new
-- environment discovers the gap. The boot check refuses to start if the current
-- month is missing, so the failure is a startup message rather than a 500 on
-- the first logged call.
-- ---------------------------------------------------------------------------
DO $$
DECLARE
    month_start date := date_trunc('month', now())::date;
    part_month  date;
BEGIN
    FOR i IN 0..3 LOOP
        part_month := (month_start + (i || ' month')::interval)::date;
        EXECUTE format(
            'CREATE TABLE IF NOT EXISTS %I PARTITION OF activity
               FOR VALUES FROM (%L) TO (%L)',
            'activity_' || to_char(part_month, 'YYYY_MM'),
            part_month,
            (part_month + interval '1 month')::date
        );
    END LOOP;
END
$$;

-- ---------------------------------------------------------------------------
-- RLS and grants.
-- ---------------------------------------------------------------------------
DO $$
DECLARE
    t text;
BEGIN
    FOREACH t IN ARRAY ARRAY[
        'activity', 'activity_link', 'task', 'task_reminder', 'playbook',
        'playbook_step', 'playbook_application', 'note', 'note_mention',
        'attachment', 'attachment_link'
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
    activity, activity_link, task, task_reminder, playbook, playbook_step,
    playbook_application, note, note_mention, attachment, attachment_link
TO crm_app;
