-- Fixes V202609111320. Forward, because that migration has been applied.
--
-- `amount_base DESC` sorts NULLs FIRST, and the Founder dashboard orders
-- `DESC NULLS LAST` — so the planner could not use the index for the ORDER BY
-- and sorted every open deal instead. The dashboard plan assertion caught it at
-- 20k deals: a Seq Scan plus a Sort, where a ten-row index walk was intended.
DROP INDEX IF EXISTS idx_opp_top_open;

CREATE INDEX idx_opp_top_open
    ON opportunity (tenant_id, amount_base DESC NULLS LAST)
    WHERE status = 'open' AND deleted_at IS NULL;
