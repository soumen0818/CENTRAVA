-- Rules for reconciliation_asset_checks (migration 0010), the same as for reconciliation_items:
-- immutable for everyone, tenant isolation, written by the worker only.
CREATE TRIGGER reconciliation_asset_checks_immutable BEFORE UPDATE OR DELETE ON reconciliation_asset_checks
  FOR EACH ROW EXECUTE FUNCTION public.raise_immutable();
--> statement-breakpoint

CREATE TRIGGER reconciliation_asset_checks_no_truncate BEFORE TRUNCATE ON reconciliation_asset_checks
  FOR EACH STATEMENT EXECUTE FUNCTION public.raise_immutable();
--> statement-breakpoint

ALTER TABLE reconciliation_asset_checks ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint

ALTER TABLE reconciliation_asset_checks FORCE ROW LEVEL SECURITY;
--> statement-breakpoint

CREATE POLICY tenant_isolation ON reconciliation_asset_checks
  USING (org_id = app_current_org_id() AND environment = app_current_environment())
  WITH CHECK (org_id = app_current_org_id() AND environment = app_current_environment());
--> statement-breakpoint

GRANT SELECT ON reconciliation_asset_checks TO centrava_app, centrava_system, centrava_readonly;
--> statement-breakpoint

GRANT INSERT ON reconciliation_asset_checks TO centrava_system;
