-- Row-level security and privileges for the tables of migration 0004 (data-model.md §2, §4.4, §4.5).
--
-- indexer_streams, chain_events and replay_requests are not tenant data: they describe the public
-- chain for everyone. The API role has no privilege on them at all. When an API endpoint needs a
-- deposit's evidence (P5-T10), it gets a policy that shows only events of the tenant's own deposits.
--
-- Only centrava_system writes these tables. UPDATE is granted per column, so raw evidence, amounts,
-- attribution and event keys can never be rewritten. Nothing can be deleted.

GRANT SELECT ON indexer_streams, chain_events, replay_requests TO centrava_system, centrava_readonly;
--> statement-breakpoint
GRANT INSERT, UPDATE (cursor, cursor_ledger, status, updated_at) ON indexer_streams TO centrava_system;
--> statement-breakpoint
GRANT INSERT, UPDATE (processing_status, attempts, last_error, decoder_version, processed_at)
  ON chain_events TO centrava_system;
--> statement-breakpoint
GRANT INSERT, UPDATE (status, completed_at, affected_count) ON replay_requests TO centrava_system;
--> statement-breakpoint

ALTER TABLE deposits ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE deposits FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON deposits
  USING (org_id = app_current_org_id() AND environment = app_current_environment())
  WITH CHECK (org_id = app_current_org_id() AND environment = app_current_environment());
--> statement-breakpoint
GRANT SELECT ON deposits TO centrava_app, centrava_system, centrava_readonly;
--> statement-breakpoint
GRANT INSERT, UPDATE (reconciliation_status) ON deposits TO centrava_system;
--> statement-breakpoint

ALTER TABLE outflows ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE outflows FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON outflows
  USING (org_id = app_current_org_id() AND environment = app_current_environment())
  WITH CHECK (org_id = app_current_org_id() AND environment = app_current_environment());
--> statement-breakpoint
GRANT SELECT ON outflows TO centrava_app, centrava_system, centrava_readonly;
--> statement-breakpoint
GRANT INSERT, UPDATE (reconciliation_status) ON outflows TO centrava_system;
