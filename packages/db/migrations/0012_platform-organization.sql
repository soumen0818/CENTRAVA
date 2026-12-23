-- The platform organization (data-model.md §4.7, plan P4-T03).
--
-- Some problems belong to no single tenant: an indexer gap or a testnet reset affects every
-- organization on the network. Their exceptions are stored under this one organization (and later
-- fanned out as notices to the affected organizations). It has no members and no data of its own,
-- and row-level security keeps it invisible to every tenant. The ID is fixed and exported as
-- PLATFORM_ORGANIZATION_ID by @centrava/db.
--
-- organizations is under FORCE ROW LEVEL SECURITY, which applies to the owner too: the row is
-- inserted as itself, with the tenant setting local to this transaction, then cleared.
SELECT set_config('app.org_id', '01900000-0000-7000-8000-000000000001', true);
--> statement-breakpoint
INSERT INTO organizations (id, name, slug)
VALUES ('01900000-0000-7000-8000-000000000001', 'Centrava platform (system)', 'centrava-platform')
ON CONFLICT (id) DO NOTHING;
--> statement-breakpoint
SELECT set_config('app.org_id', '', true);
