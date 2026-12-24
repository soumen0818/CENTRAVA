-- Housekeeping jobs (P6-T07, ADR-0008). The worker runs scheduled jobs with pg-boss, which keeps its
-- queue in a schema of its own. The schema is made here; pg-boss creates and upgrades its tables
-- inside it when the worker starts (as centrava_system, which may create objects in this schema
-- only: never in public, and it gets nothing on our tables from this). Our tables never reference it.
CREATE SCHEMA pgboss;
--> statement-breakpoint
REVOKE ALL ON SCHEMA pgboss FROM PUBLIC;
--> statement-breakpoint
GRANT USAGE, CREATE ON SCHEMA pgboss TO centrava_system;
--> statement-breakpoint
-- Once a rotation's overlap has ended, housekeeping destroys the previous secret's ciphertext.
GRANT UPDATE (previous_secret_ciphertext, previous_secret_expires_at) ON webhook_endpoints TO centrava_system;
