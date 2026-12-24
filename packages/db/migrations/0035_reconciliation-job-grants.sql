-- The worker claims, renews and ends runs (P8-T02). Still no grant for centrava_app: starting a run
-- from the API comes with P8-T03.
GRANT UPDATE (status_reason, attempts, lease_expires_at) ON reconciliation_runs TO centrava_system;
