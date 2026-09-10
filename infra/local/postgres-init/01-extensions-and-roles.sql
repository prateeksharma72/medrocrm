-- Mirrors the production bootstrap: the extensions the schema depends on
-- (TAD 1.3, Appendix A) and the two roles from TAD 3.9.

CREATE EXTENSION IF NOT EXISTS pg_trgm;    -- fuzzy name+company dedupe (FR-02.4)
CREATE EXTENSION IF NOT EXISTS citext;     -- case-insensitive email columns
CREATE EXTENSION IF NOT EXISTS btree_gin;  -- composite GIN on tenant_id + jsonb

-- crm_migrate owns DDL and runs migrations; crm_app is the runtime role and
-- must never hold UPDATE or DELETE on audit_event (FR-14.1).
CREATE ROLE crm_migrate LOGIN PASSWORD 'crm_migrate';
CREATE ROLE crm_app     LOGIN PASSWORD 'crm_app';

GRANT ALL ON SCHEMA public TO crm_migrate;
GRANT USAGE ON SCHEMA public TO crm_app;
ALTER DEFAULT PRIVILEGES FOR ROLE crm_migrate IN SCHEMA public
    GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO crm_app;
ALTER DEFAULT PRIVILEGES FOR ROLE crm_migrate IN SCHEMA public
    GRANT USAGE, SELECT ON SEQUENCES TO crm_app;
