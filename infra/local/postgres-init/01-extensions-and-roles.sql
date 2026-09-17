-- Mirrors the production bootstrap: the extensions the schema depends on
-- (TAD 1.3, Appendix A) and the two roles from TAD 3.9.

CREATE EXTENSION IF NOT EXISTS pg_trgm;    -- fuzzy name+company dedupe (FR-02.4)
CREATE EXTENSION IF NOT EXISTS citext;     -- case-insensitive email columns
CREATE EXTENSION IF NOT EXISTS btree_gin;  -- composite GIN on tenant_id + jsonb

-- crm_migrate owns DDL and runs migrations; crm_app is the runtime role and
-- must never hold UPDATE or DELETE on audit_event (FR-14.1).
CREATE ROLE crm_migrate LOGIN PASSWORD 'crm_migrate';
CREATE ROLE crm_app     LOGIN PASSWORD 'crm_app';

-- crm_relay is the outbox relay, and the one place in the system that is
-- legitimately cross-tenant: it drains one queue for the whole installation and
-- cannot know which tenant a row belongs to until it has read the row.
--
-- BYPASSRLS is therefore unavoidable for it. What keeps that honest is reach:
-- the migration grants crm_relay privileges on `outbox` and nothing else, so a
-- leaked credential exposes undelivered event envelopes and no business table.
-- The alternative — giving crm_app the bypass — would have made every request
-- path cross-tenant capable, which is the thing ADR-05 exists to prevent.
--
-- Created here rather than in a migration because CREATE ROLE ... BYPASSRLS
-- requires a superuser, and crm_migrate deliberately is not one.
CREATE ROLE crm_relay   LOGIN PASSWORD 'crm_relay' BYPASSRLS;
GRANT USAGE ON SCHEMA public TO crm_relay;

-- crm_search owns the search_*_ids SECURITY DEFINER functions (FR-12.1). It
-- needs BYPASSRLS so the GIN index can serve `@@` (ts_match_vq is not
-- LEAKPROOF), and nothing else: NOLOGIN, SELECT on the searchable tables only
-- (granted by the migration), and each function filters on app.tenant_id
-- itself. crm_migrate is a member only so the migration can hand it ownership;
-- CREATE on the schema is what Postgres requires of a new function owner.
CREATE ROLE crm_search NOLOGIN BYPASSRLS;
GRANT USAGE, CREATE ON SCHEMA public TO crm_search;
GRANT crm_search TO crm_migrate;

GRANT ALL ON SCHEMA public TO crm_migrate;
GRANT USAGE ON SCHEMA public TO crm_app;

-- CREATE on the *database*, not just the schema. pg_trgm, citext and btree_gin
-- are trusted extensions (PG13+), which means a non-superuser may install them
-- — but only with this privilege. Without it `pnpm db:migrate` fails on the
-- first line of migration 0001 with "permission denied to create extension".
DO $$
BEGIN
    EXECUTE format('GRANT CREATE ON DATABASE %I TO crm_migrate', current_database());
END
$$;
ALTER DEFAULT PRIVILEGES FOR ROLE crm_migrate IN SCHEMA public
    GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO crm_app;
ALTER DEFAULT PRIVILEGES FOR ROLE crm_migrate IN SCHEMA public
    GRANT USAGE, SELECT ON SEQUENCES TO crm_app;
