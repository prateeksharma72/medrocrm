-- FR-09.1: the Founder dashboard's top ten open deals.
--
-- Walked backwards and stopped after ten rows, so the dashboard's cost does not
-- grow with the size of the pipeline.
CREATE INDEX idx_opp_top_open
    ON opportunity (tenant_id, amount_base DESC)
    WHERE status = 'open' AND deleted_at IS NULL;
