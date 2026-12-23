-- API key verification (P5-T03, security-architecture.md §1.2, verification log O13).
--
-- A request with an API key says nothing else about its tenant: the key itself decides the
-- organization and environment. So the key's row must be found by its prefix *before* any tenant
-- context exists, which row-level security forbids for centrava_app (and centrava_app may not read
-- secret_hash at all, migration 0009).
--
-- centrava_auth already resolves sessions before a tenant is known (migration 0016). It may now
-- also read the columns needed to verify a key, and nothing else of api_keys: not the name, not who
-- created it, and it can never write, revoke or delete a key.
GRANT SELECT (id, org_id, environment, prefix, secret_hash, pepper_version, permissions, expires_at, revoked_at)
  ON api_keys TO centrava_auth;
