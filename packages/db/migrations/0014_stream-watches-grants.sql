-- Privileges for stream_watches (migration 0013, plan P4-T04).
--
-- Like indexer_streams, stream_watches is indexer state about the public chain, not tenant data:
-- the API role has no privilege on it. Only centrava_system writes it, and after a row exists it can
-- change only the catch-up status: a destination's stream, address and first ledger never change.
-- Nothing can be deleted.
GRANT SELECT ON stream_watches TO centrava_system, centrava_readonly;
--> statement-breakpoint
GRANT INSERT, UPDATE (status, updated_at) ON stream_watches TO centrava_system;
