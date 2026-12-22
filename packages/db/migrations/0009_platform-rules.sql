-- Row-level security, privileges and immutability for the tables of migration 0008
-- (data-model.md §2, §4.7–4.10). Same rules as before: tenant policies with FORCE, UPDATE granted per
-- column, no DELETE except where a written reason says so.

-- A finished reconciliation run is a record: it may change only while it is running.
CREATE FUNCTION public.reconciliation_run_frozen() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog
AS $$
BEGIN
  IF TG_OP = 'DELETE' OR OLD.status <> 'running' THEN
    RAISE EXCEPTION 'reconciliation run % is finished and cannot change', OLD.id
      USING ERRCODE = 'restrict_violation';
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint

REVOKE ALL ON FUNCTION public.reconciliation_run_frozen() FROM PUBLIC;
--> statement-breakpoint

CREATE TRIGGER reconciliation_runs_frozen BEFORE UPDATE OR DELETE ON reconciliation_runs
  FOR EACH ROW EXECUTE FUNCTION public.reconciliation_run_frozen();
--> statement-breakpoint

-- Append-only records, for everyone including the owner (raise_immutable comes from migration 0007).
CREATE TRIGGER exception_events_immutable BEFORE UPDATE OR DELETE ON exception_events
  FOR EACH ROW EXECUTE FUNCTION public.raise_immutable();
--> statement-breakpoint

CREATE TRIGGER exception_events_no_truncate BEFORE TRUNCATE ON exception_events
  FOR EACH STATEMENT EXECUTE FUNCTION public.raise_immutable();
--> statement-breakpoint

CREATE TRIGGER reconciliation_items_immutable BEFORE UPDATE OR DELETE ON reconciliation_items
  FOR EACH ROW EXECUTE FUNCTION public.raise_immutable();
--> statement-breakpoint

CREATE TRIGGER reconciliation_items_no_truncate BEFORE TRUNCATE ON reconciliation_items
  FOR EACH STATEMENT EXECUTE FUNCTION public.raise_immutable();
--> statement-breakpoint

CREATE TRIGGER outbox_events_immutable BEFORE UPDATE OR DELETE ON outbox_events
  FOR EACH ROW EXECUTE FUNCTION public.raise_immutable();
--> statement-breakpoint

CREATE TRIGGER outbox_events_no_truncate BEFORE TRUNCATE ON outbox_events
  FOR EACH STATEMENT EXECUTE FUNCTION public.raise_immutable();
--> statement-breakpoint

CREATE TRIGGER audit_logs_immutable BEFORE UPDATE OR DELETE ON audit_logs
  FOR EACH ROW EXECUTE FUNCTION public.raise_immutable();
--> statement-breakpoint

CREATE TRIGGER audit_logs_no_truncate BEFORE TRUNCATE ON audit_logs
  FOR EACH STATEMENT EXECUTE FUNCTION public.raise_immutable();
--> statement-breakpoint

CREATE TRIGGER reconciliation_runs_no_truncate BEFORE TRUNCATE ON reconciliation_runs
  FOR EACH STATEMENT EXECUTE FUNCTION public.raise_immutable();
--> statement-breakpoint

-- Tenant isolation.
ALTER TABLE exceptions ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint

ALTER TABLE exceptions FORCE ROW LEVEL SECURITY;
--> statement-breakpoint

CREATE POLICY tenant_isolation ON exceptions
  USING (org_id = app_current_org_id() AND environment = app_current_environment())
  WITH CHECK (org_id = app_current_org_id() AND environment = app_current_environment());
--> statement-breakpoint

ALTER TABLE exception_events ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint

ALTER TABLE exception_events FORCE ROW LEVEL SECURITY;
--> statement-breakpoint

CREATE POLICY tenant_isolation ON exception_events
  USING (org_id = app_current_org_id() AND environment = app_current_environment())
  WITH CHECK (org_id = app_current_org_id() AND environment = app_current_environment());
--> statement-breakpoint

ALTER TABLE reconciliation_runs ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint

ALTER TABLE reconciliation_runs FORCE ROW LEVEL SECURITY;
--> statement-breakpoint

CREATE POLICY tenant_isolation ON reconciliation_runs
  USING (org_id = app_current_org_id() AND environment = app_current_environment())
  WITH CHECK (org_id = app_current_org_id() AND environment = app_current_environment());
--> statement-breakpoint

ALTER TABLE reconciliation_items ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint

ALTER TABLE reconciliation_items FORCE ROW LEVEL SECURITY;
--> statement-breakpoint

CREATE POLICY tenant_isolation ON reconciliation_items
  USING (org_id = app_current_org_id() AND environment = app_current_environment())
  WITH CHECK (org_id = app_current_org_id() AND environment = app_current_environment());
--> statement-breakpoint

ALTER TABLE api_keys ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint

ALTER TABLE api_keys FORCE ROW LEVEL SECURITY;
--> statement-breakpoint

CREATE POLICY tenant_isolation ON api_keys
  USING (org_id = app_current_org_id() AND environment = app_current_environment())
  WITH CHECK (org_id = app_current_org_id() AND environment = app_current_environment());
--> statement-breakpoint

ALTER TABLE webhook_endpoints ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint

ALTER TABLE webhook_endpoints FORCE ROW LEVEL SECURITY;
--> statement-breakpoint

CREATE POLICY tenant_isolation ON webhook_endpoints
  USING (org_id = app_current_org_id() AND environment = app_current_environment())
  WITH CHECK (org_id = app_current_org_id() AND environment = app_current_environment());
--> statement-breakpoint

ALTER TABLE outbox_events ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint

ALTER TABLE outbox_events FORCE ROW LEVEL SECURITY;
--> statement-breakpoint

CREATE POLICY tenant_isolation ON outbox_events
  USING (org_id = app_current_org_id() AND environment = app_current_environment())
  WITH CHECK (org_id = app_current_org_id() AND environment = app_current_environment());
--> statement-breakpoint

ALTER TABLE webhook_deliveries ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint

ALTER TABLE webhook_deliveries FORCE ROW LEVEL SECURITY;
--> statement-breakpoint

CREATE POLICY tenant_isolation ON webhook_deliveries
  USING (org_id = app_current_org_id() AND environment = app_current_environment())
  WITH CHECK (org_id = app_current_org_id() AND environment = app_current_environment());
--> statement-breakpoint

ALTER TABLE webhook_attempts ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint

ALTER TABLE webhook_attempts FORCE ROW LEVEL SECURITY;
--> statement-breakpoint

CREATE POLICY tenant_isolation ON webhook_attempts
  USING (org_id = app_current_org_id() AND environment = app_current_environment())
  WITH CHECK (org_id = app_current_org_id() AND environment = app_current_environment());
--> statement-breakpoint

ALTER TABLE idempotency_keys ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint

ALTER TABLE idempotency_keys FORCE ROW LEVEL SECURITY;
--> statement-breakpoint

CREATE POLICY tenant_isolation ON idempotency_keys
  USING (org_id = app_current_org_id() AND environment = app_current_environment())
  WITH CHECK (org_id = app_current_org_id() AND environment = app_current_environment());
--> statement-breakpoint

-- Audit entries without an environment (organization-wide actions) are visible in both environments.
ALTER TABLE audit_logs ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint

ALTER TABLE audit_logs FORCE ROW LEVEL SECURITY;
--> statement-breakpoint

CREATE POLICY tenant_isolation ON audit_logs
  USING (org_id = app_current_org_id() AND (environment IS NULL OR environment = app_current_environment()))
  WITH CHECK (org_id = app_current_org_id() AND (environment IS NULL OR environment = app_current_environment()));
--> statement-breakpoint

-- Exceptions are opened by the indexer and worker; people change their status through the API.
GRANT SELECT ON exceptions, exception_events TO centrava_app, centrava_system, centrava_readonly;
--> statement-breakpoint

GRANT INSERT, UPDATE (status, resolved_at, resolved_by, resolution_note, details) ON exceptions TO centrava_system;
--> statement-breakpoint

GRANT UPDATE (status, resolved_at, resolved_by, resolution_note) ON exceptions TO centrava_app;
--> statement-breakpoint

GRANT INSERT ON exception_events TO centrava_app, centrava_system;
--> statement-breakpoint

-- Runs are executed by the worker. Starting one from the API (P8) will add a grant for centrava_app.
GRANT SELECT ON reconciliation_runs, reconciliation_items TO centrava_app, centrava_system, centrava_readonly;
--> statement-breakpoint

GRANT INSERT, UPDATE (snapshot_ledger, status, finished_at) ON reconciliation_runs TO centrava_system;
--> statement-breakpoint

GRANT INSERT ON reconciliation_items TO centrava_system;
--> statement-breakpoint

-- API keys: no service can read secret_hash through these grants. Verifying a key happens before the
-- tenant is known, through a dedicated role decided in P5 (verification log O13).
GRANT SELECT (id, org_id, environment, name, prefix, pepper_version, last4, permissions, created_by, created_at,
  last_used_at, expires_at, revoked_at, revoked_by) ON api_keys TO centrava_app, centrava_readonly;
--> statement-breakpoint

GRANT INSERT, UPDATE (name, last_used_at, revoked_at, revoked_by) ON api_keys TO centrava_app;
--> statement-breakpoint

-- Webhook endpoints: the API stores encrypted secrets but cannot read them back; only the worker,
-- which signs deliveries, can.
GRANT SELECT (id, org_id, environment, url, description, event_types, status, previous_secret_expires_at, created_by,
  created_at, updated_at) ON webhook_endpoints TO centrava_app, centrava_readonly;
--> statement-breakpoint

GRANT INSERT, UPDATE (url, description, event_types, status, secret_ciphertext, previous_secret_ciphertext,
  previous_secret_expires_at, updated_at) ON webhook_endpoints TO centrava_app;
--> statement-breakpoint

GRANT SELECT, UPDATE (status, updated_at) ON webhook_endpoints TO centrava_system;
--> statement-breakpoint

GRANT SELECT ON outbox_events, webhook_deliveries, webhook_attempts TO centrava_app, centrava_system, centrava_readonly;
--> statement-breakpoint

GRANT INSERT ON outbox_events TO centrava_app, centrava_system;
--> statement-breakpoint

GRANT INSERT, UPDATE (status, attempt_count, next_attempt_at, last_attempt_at) ON webhook_deliveries TO centrava_system;
--> statement-breakpoint

-- Manual retry from the API (webhooks:write).
GRANT UPDATE (status, next_attempt_at) ON webhook_deliveries TO centrava_app;
--> statement-breakpoint

-- The excerpt is cleared after 90 days (data-model.md §6).
GRANT INSERT, UPDATE (response_body_excerpt) ON webhook_attempts TO centrava_system;
--> statement-breakpoint

GRANT SELECT, INSERT, UPDATE (status, response_status, response_body) ON idempotency_keys TO centrava_app;
--> statement-breakpoint

-- The only DELETE privilege in the schema: idempotency keys are temporary by design (24 hours), and
-- the worker removes expired ones. They are not records of anything that happened.
GRANT SELECT, DELETE ON idempotency_keys TO centrava_system;
--> statement-breakpoint

-- The audit log: written by the API and the worker, read by the API. It holds IP addresses, so the
-- readonly role does not see it.
GRANT SELECT ON audit_logs TO centrava_app;
--> statement-breakpoint

GRANT INSERT ON audit_logs TO centrava_app, centrava_system;
