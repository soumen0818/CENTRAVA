-- Row-level security and privileges for the tables of migration 0002 (data-model.md §2, §4.2, §4.3).
--
-- Policies: a session sees and writes only rows of its own organization and environment. FORCE
-- applies the policy to the table owner too. Foreign-key checks are not subject to policies, which
-- is why the tenant tables' foreign keys include org_id and environment.
--
-- Privileges are per column for UPDATE: columns that identify a record or decide who a payment
-- belongs to (address, routing_id, customer_id, …) can never be changed by a service. Nothing can
-- be deleted: destinations and customers are archived, addresses and allow-list entries disabled.

-- organizations: a tenant sees only itself. It has no environment: one organization has both.
-- Creating and changing organizations arrives with Better Auth (P5-T02).
ALTER TABLE organizations ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE organizations FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON organizations
  USING (id = app_current_org_id())
  WITH CHECK (id = app_current_org_id());
--> statement-breakpoint
GRANT SELECT ON organizations TO centrava_app, centrava_system, centrava_readonly;
--> statement-breakpoint

-- assets: a global catalogue without tenant data, so no policy. No service can write it: only
-- migrations and seeds add assets, so a stolen API key or service login cannot add a fake token.
GRANT SELECT ON assets TO centrava_app, centrava_system, centrava_readonly;
--> statement-breakpoint

ALTER TABLE destinations ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE destinations FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON destinations
  USING (org_id = app_current_org_id() AND environment = app_current_environment())
  WITH CHECK (org_id = app_current_org_id() AND environment = app_current_environment());
--> statement-breakpoint
GRANT SELECT ON destinations TO centrava_app, centrava_system, centrava_readonly;
--> statement-breakpoint
GRANT INSERT, UPDATE (label, status) ON destinations TO centrava_app;
--> statement-breakpoint

ALTER TABLE destination_assets ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE destination_assets FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON destination_assets
  USING (org_id = app_current_org_id() AND environment = app_current_environment())
  WITH CHECK (org_id = app_current_org_id() AND environment = app_current_environment());
--> statement-breakpoint
GRANT SELECT ON destination_assets TO centrava_app, centrava_system, centrava_readonly;
--> statement-breakpoint
GRANT INSERT, UPDATE (enabled) ON destination_assets TO centrava_app;
--> statement-breakpoint

ALTER TABLE customers ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE customers FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON customers
  USING (org_id = app_current_org_id() AND environment = app_current_environment())
  WITH CHECK (org_id = app_current_org_id() AND environment = app_current_environment());
--> statement-breakpoint
GRANT SELECT ON customers TO centrava_app, centrava_system, centrava_readonly;
--> statement-breakpoint
GRANT INSERT, UPDATE (display_name, metadata, status, updated_at) ON customers TO centrava_app;
--> statement-breakpoint

ALTER TABLE deposit_addresses ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE deposit_addresses FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON deposit_addresses
  USING (org_id = app_current_org_id() AND environment = app_current_environment())
  WITH CHECK (org_id = app_current_org_id() AND environment = app_current_environment());
--> statement-breakpoint
GRANT SELECT ON deposit_addresses TO centrava_app, centrava_system, centrava_readonly;
--> statement-breakpoint
GRANT INSERT, UPDATE (status, disabled_at, disabled_by) ON deposit_addresses TO centrava_app;
