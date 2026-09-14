-- FR-09.1: the Founder dashboard lists the most recent SLA breaches.
--
-- Partial, because breached leads are a small fraction of all leads and the
-- query only ever asks for them; newest first, because it stops at ten.
CREATE INDEX idx_lead_sla_breached
    ON lead (tenant_id, sla_breached_at DESC)
    WHERE sla_breached_at IS NOT NULL AND deleted_at IS NULL;
