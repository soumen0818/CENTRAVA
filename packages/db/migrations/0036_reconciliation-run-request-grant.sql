-- The API starts reconciliation runs (P8-T03). Only the columns of a request: status, results and the
-- worker's lease keep their defaults, so the API can never store a run that looks finished.
GRANT INSERT (id, org_id, environment, requested_by_type, requested_by, scope) ON reconciliation_runs TO centrava_app;
