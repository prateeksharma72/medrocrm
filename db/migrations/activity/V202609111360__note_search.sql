-- FR-12.1: global search over notes.
--
-- Notes are stored as sanitised HTML (FR-05.3), so the vector is built from the
-- text with tags stripped — otherwise searching "strong" or "href" would match
-- every formatted note. Capped at 100k characters: to_tsvector has a 1 MB limit
-- on its output, and a pasted document should not make its note unsaveable.
ALTER TABLE note
    ADD COLUMN search_vector tsvector GENERATED ALWAYS AS (
        to_tsvector('simple', left(regexp_replace(body_html, '<[^>]+>', ' ', 'g'), 100000))
    ) STORED;

CREATE INDEX idx_note_search ON note USING gin (search_vector);
