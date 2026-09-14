-- FR-12.1: global search over contacts and accounts.
--
-- Generated columns, so the vector can never drift from the row it describes —
-- there is no trigger to forget and no backfill job to fail. The 'simple'
-- configuration and not 'english': names are not English words, and stemming
-- "Rangan" or "Mathews" produces matches nobody typed.
--
-- A STORED generated column rewrites the table when added. At MVP volumes that
-- is seconds; past a few million rows this becomes an expand/contract change.

ALTER TABLE contact
    ADD COLUMN search_vector tsvector GENERATED ALWAYS AS (
        to_tsvector('simple',
            coalesce(first_name, '') || ' ' || coalesce(last_name, '') || ' ' || coalesce(title, ''))
    ) STORED;

CREATE INDEX idx_contact_search ON contact USING gin (search_vector);

-- Typeahead tolerates a typo in a name, which a token match cannot.
CREATE INDEX idx_contact_name_trgm
    ON contact USING gin ((coalesce(first_name, '') || ' ' || coalesce(last_name, '')) gin_trgm_ops);

ALTER TABLE account
    ADD COLUMN search_vector tsvector GENERATED ALWAYS AS (
        to_tsvector('simple',
            coalesce(name, '') || ' ' || coalesce(legal_name, '') || ' ' || coalesce(website, ''))
    ) STORED;

CREATE INDEX idx_account_search ON account USING gin (search_vector);
