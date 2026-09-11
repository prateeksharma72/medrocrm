-- Migration 0014 — notifications (FR-13.1, FR-13.2).
--
-- Two channels for the MVP: in-app and email (CLAUDE.md). Browser push and
-- Slack are cut, but the preference model below covers all four, so adding a
-- channel is a row rather than a migration — which is the point of writing the
-- constraint as a list instead of a boolean per channel.

CREATE TABLE notification (
    id        uuid PRIMARY KEY,
    tenant_id uuid NOT NULL REFERENCES tenant (id),
    user_id   uuid NOT NULL REFERENCES app_user (id),

    /** From the FR-13.2 catalogue: lead.assigned, task.due, sla.breached, … */
    event_type text NOT NULL,
    title      text NOT NULL,
    body       text,

    /** Where clicking it should go. */
    related_type related_type,
    related_id   uuid,

    /**
     * Urgent notifications bypass the digest (FR-13.1: an SLA breach and an
     * @mention are always immediate). A column rather than a lookup in code, so
     * the digest query can exclude them without knowing the catalogue.
     */
    urgent     boolean NOT NULL DEFAULT false,

    read_at    timestamptz,
    /** When the email actually went out; NULL while it is still queued. */
    emailed_at timestamptz,
    /** NULL for an in-app-only notification. */
    email_due_at timestamptz,

    source_event_id uuid,
    created_at timestamptz NOT NULL DEFAULT now(),

    CONSTRAINT chk_notification_related
        CHECK ((related_type IS NULL) = (related_id IS NULL))
);

-- The unread badge and the in-app list: one user, newest first.
CREATE INDEX idx_notification_user
    ON notification (tenant_id, user_id, created_at DESC);

CREATE INDEX idx_notification_unread
    ON notification (tenant_id, user_id)
    WHERE read_at IS NULL;

-- The digest sweep: everything due for email that has not been sent.
CREATE INDEX idx_notification_email_due
    ON notification (email_due_at)
    WHERE emailed_at IS NULL AND email_due_at IS NOT NULL;

-- One notification per (user, event, type). The same domain event legitimately
-- notifies several people, and a redelivery must not notify any of them twice.
CREATE UNIQUE INDEX uq_notification_source
    ON notification (user_id, source_event_id, event_type)
    WHERE source_event_id IS NOT NULL;

-- ---------------------------------------------------------------------------
-- notification_preference — FR-13.1 "per-user, per-event-type preferences".
--
-- A row is an OVERRIDE. The absence of a row means the catalogue default
-- applies, which is what makes adding an event type not require back-filling a
-- row for every user — the failure mode that turns a new notification into a
-- migration nobody remembers to write.
-- ---------------------------------------------------------------------------
CREATE TABLE notification_preference (
    id         uuid PRIMARY KEY,
    tenant_id  uuid NOT NULL REFERENCES tenant (id),
    user_id    uuid NOT NULL REFERENCES app_user (id) ON DELETE CASCADE,
    event_type text NOT NULL,
    channel    text NOT NULL,
    enabled    boolean NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),

    -- All four channels, including the two the MVP does not send on. A
    -- preference the user set for Slack should survive Slack being switched on.
    CONSTRAINT chk_notification_channel
        CHECK (channel IN ('in_app', 'email', 'push', 'slack'))
);

CREATE UNIQUE INDEX uq_notification_preference
    ON notification_preference (user_id, event_type, channel);

ALTER TABLE notification ENABLE ROW LEVEL SECURITY;
ALTER TABLE notification FORCE ROW LEVEL SECURITY;
CREATE POLICY notification_tenant_isolation ON notification
    USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);

ALTER TABLE notification_preference ENABLE ROW LEVEL SECURITY;
ALTER TABLE notification_preference FORCE ROW LEVEL SECURITY;
CREATE POLICY notification_preference_tenant_isolation ON notification_preference
    USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);

GRANT SELECT, INSERT, UPDATE, DELETE ON notification, notification_preference
TO crm_app;
