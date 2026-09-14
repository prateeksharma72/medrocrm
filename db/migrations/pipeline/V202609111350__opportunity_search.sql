-- FR-12.1: global search over opportunities. See the account/contact migration
-- of the same day for why these are generated columns in the 'simple' config.

ALTER TABLE opportunity
    ADD COLUMN search_vector tsvector GENERATED ALWAYS AS (
        to_tsvector('simple', coalesce(name, '') || ' ' || coalesce(next_step, ''))
    ) STORED;

CREATE INDEX idx_opp_search ON opportunity USING gin (search_vector);

CREATE INDEX idx_opp_name_trgm ON opportunity USING gin (name gin_trgm_ops);
