-- Idempotency keys (P5-T05, api-guidelines.md §8).
--
-- A key is kept for 24 hours; after that the client may use it for a new request. The worker deletes
-- expired rows (centrava_system holds the schema's only DELETE privilege, migration 0009), but until
-- it runs, an expired row still occupies the key. centrava_app may now replace such a row in place
-- (INSERT … ON CONFLICT DO UPDATE … WHERE expires_at <= now()): it rewrites the request columns and
-- the times. It still cannot delete rows, and the WHERE clause in the API's statement keeps it from
-- touching a key that is still live.
GRANT UPDATE (request_fingerprint, method, path, created_at, expires_at) ON idempotency_keys TO centrava_app;
