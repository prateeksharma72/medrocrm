-- FR-12.1 / NFR-01: token search that can use its GIN index under RLS.
--
-- `@@` is ts_match_vq, which is not LEAKPROOF. Beneath a row-security qual
-- Postgres refuses to use a non-leakproof operator as an index condition, so
-- as crm_app every typeahead scanned the whole table (measured: seq scan,
-- 49,000 rows filtered, ~49 ms at 50k leads, growing linearly).
--
-- Each function below answers only "which ids in THIS tenant match, and how
-- well". It runs as crm_search (BYPASSRLS), so the planner may use the GIN
-- index; tenancy is enforced inside the function from app.tenant_id, which it
-- refuses to run without. There is no tenant parameter, so a caller cannot ask
-- about another tenant. The caller then joins the ids back to the table as
-- crm_app, under RLS and the record ACL, and that is where visibility is
-- decided. crm_search holds SELECT on the searchable tables and nothing else.
--
-- crm_search itself is created by the bootstrap (CREATE ROLE ... BYPASSRLS
-- needs a superuser, which crm_migrate deliberately is not).

GRANT SELECT ON lead, contact, account, opportunity, note TO crm_search;

CREATE FUNCTION search_lead_ids(query text, lim int)
RETURNS TABLE (id uuid, rank real)
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
    tenant uuid := nullif(current_setting('app.tenant_id', true), '')::uuid;
BEGIN
    IF tenant IS NULL THEN
        RAISE EXCEPTION 'search_lead_ids called without app.tenant_id';
    END IF;
    RETURN QUERY
        SELECT l.id, ts_rank(l.search_vector, q)
          FROM public.lead l, to_tsquery('simple', query) q
         WHERE l.tenant_id = tenant
           AND l.deleted_at IS NULL
           AND l.merged_into_id IS NULL
           AND l.search_vector @@ q
         ORDER BY 2 DESC, l.created_at DESC
         LIMIT lim;
END
$$;

CREATE FUNCTION search_contact_ids(query text, lim int)
RETURNS TABLE (id uuid, rank real)
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
    tenant uuid := nullif(current_setting('app.tenant_id', true), '')::uuid;
BEGIN
    IF tenant IS NULL THEN
        RAISE EXCEPTION 'search_contact_ids called without app.tenant_id';
    END IF;
    RETURN QUERY
        SELECT c.id, ts_rank(c.search_vector, q)
          FROM public.contact c, to_tsquery('simple', query) q
         WHERE c.tenant_id = tenant
           AND c.deleted_at IS NULL
           AND c.search_vector @@ q
         ORDER BY 2 DESC, c.created_at DESC
         LIMIT lim;
END
$$;

CREATE FUNCTION search_account_ids(query text, lim int)
RETURNS TABLE (id uuid, rank real)
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
    tenant uuid := nullif(current_setting('app.tenant_id', true), '')::uuid;
BEGIN
    IF tenant IS NULL THEN
        RAISE EXCEPTION 'search_account_ids called without app.tenant_id';
    END IF;
    RETURN QUERY
        SELECT a.id, ts_rank(a.search_vector, q)
          FROM public.account a, to_tsquery('simple', query) q
         WHERE a.tenant_id = tenant
           AND a.deleted_at IS NULL
           AND a.search_vector @@ q
         ORDER BY 2 DESC, a.created_at DESC
         LIMIT lim;
END
$$;

CREATE FUNCTION search_opportunity_ids(query text, lim int)
RETURNS TABLE (id uuid, rank real)
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
    tenant uuid := nullif(current_setting('app.tenant_id', true), '')::uuid;
BEGIN
    IF tenant IS NULL THEN
        RAISE EXCEPTION 'search_opportunity_ids called without app.tenant_id';
    END IF;
    RETURN QUERY
        SELECT o.id, ts_rank(o.search_vector, q)
          FROM public.opportunity o, to_tsquery('simple', query) q
         WHERE o.tenant_id = tenant
           AND o.deleted_at IS NULL
           AND o.search_vector @@ q
         ORDER BY 2 DESC, o.created_at DESC
         LIMIT lim;
END
$$;

CREATE FUNCTION search_note_ids(query text, lim int)
RETURNS TABLE (id uuid, rank real)
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
    tenant uuid := nullif(current_setting('app.tenant_id', true), '')::uuid;
BEGIN
    IF tenant IS NULL THEN
        RAISE EXCEPTION 'search_note_ids called without app.tenant_id';
    END IF;
    RETURN QUERY
        SELECT n.id, ts_rank(n.search_vector, q)
          FROM public.note n, to_tsquery('simple', query) q
         WHERE n.tenant_id = tenant
           AND n.deleted_at IS NULL
           AND n.search_vector @@ q
         ORDER BY 2 DESC, n.created_at DESC
         LIMIT lim;
END
$$;

ALTER FUNCTION search_lead_ids(text, int)        OWNER TO crm_search;
ALTER FUNCTION search_contact_ids(text, int)     OWNER TO crm_search;
ALTER FUNCTION search_account_ids(text, int)     OWNER TO crm_search;
ALTER FUNCTION search_opportunity_ids(text, int) OWNER TO crm_search;
ALTER FUNCTION search_note_ids(text, int)        OWNER TO crm_search;

REVOKE EXECUTE ON FUNCTION search_lead_ids(text, int)        FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION search_contact_ids(text, int)     FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION search_account_ids(text, int)     FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION search_opportunity_ids(text, int) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION search_note_ids(text, int)        FROM PUBLIC;

GRANT EXECUTE ON FUNCTION search_lead_ids(text, int)        TO crm_app;
GRANT EXECUTE ON FUNCTION search_contact_ids(text, int)     TO crm_app;
GRANT EXECUTE ON FUNCTION search_account_ids(text, int)     TO crm_app;
GRANT EXECUTE ON FUNCTION search_opportunity_ids(text, int) TO crm_app;
GRANT EXECUTE ON FUNCTION search_note_ids(text, int)        TO crm_app;
