-- Tenant context for row-level security (docs/architecture/data-model.md §2, ADR-0006).
--
-- The API runs every request inside tenantTx (src/tenant.ts), which first calls
-- set_config('app.org_id', …, true) and set_config('app.environment', …, true). The `true` makes
-- both settings transaction-local: they disappear at COMMIT or ROLLBACK, so they can never leak
-- to the next request that reuses the pooled connection.
--
-- Every tenant table's policy compares its rows with the two functions below. When the context
-- is missing (never set, or empty after an earlier transaction ended) they raise an error, so a
-- query that forgot the context FAILS instead of silently returning rows. That is "fail closed".
--
-- Roles (created outside migrations, see packages/db/README.md and
-- infra/compose/postgres/create-roles.sh): centrava_owner runs migrations and owns every object;
-- centrava_app (API, subject to RLS), centrava_system (indexer and worker, BYPASSRLS) and
-- centrava_readonly (analytics/support, NOLOGIN group role) get only what each migration grants.

CREATE FUNCTION public.app_current_org_id() RETURNS uuid
  LANGUAGE plpgsql
  STABLE
  PARALLEL RESTRICTED
  SET search_path = pg_catalog
AS $$
DECLARE
  value text := current_setting('app.org_id', true);
BEGIN
  IF value IS NULL OR value = '' THEN
    RAISE EXCEPTION 'tenant context is not set (app.org_id)' USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN value::uuid;
END;
$$;
--> statement-breakpoint

CREATE FUNCTION public.app_current_environment() RETURNS public.environment
  LANGUAGE plpgsql
  STABLE
  PARALLEL RESTRICTED
  SET search_path = pg_catalog
AS $$
DECLARE
  value text := current_setting('app.environment', true);
BEGIN
  IF value IS NULL OR value = '' THEN
    RAISE EXCEPTION 'tenant context is not set (app.environment)' USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN value::public.environment;
END;
$$;
--> statement-breakpoint

-- Least privilege on the schema: nobody but the owner may create objects, and only our roles
-- may use it. (PostgreSQL 15+ already denies CREATE to PUBLIC; this also removes USAGE.)
REVOKE ALL ON SCHEMA public FROM PUBLIC;
--> statement-breakpoint
GRANT USAGE ON SCHEMA public TO centrava_app, centrava_system, centrava_readonly;
--> statement-breakpoint

-- Functions are executable by PUBLIC by default; restrict them to our roles.
REVOKE ALL ON FUNCTION public.app_current_org_id(), public.app_current_environment() FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION public.app_current_org_id(), public.app_current_environment()
  TO centrava_app, centrava_system, centrava_readonly;
