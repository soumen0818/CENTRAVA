-- Privileges, row-level security and the session cap for the auth tables of migration 0015
-- (P5-T02, data-model.md §2 and §4.1, security-architecture.md §1.1).
--
-- Better Auth runs in the API with its own database role, centrava_auth (LOGIN, NOINHERIT,
-- BYPASSRLS, created outside migrations like the other roles). It must work before any tenant is
-- known (sign-up, sign-in, creating an organization, listing a user's organizations), so it bypasses
-- row-level security; in exchange it is granted only the identity tables below and nothing else:
-- no customer, deposit, ledger or key data. No other service can read password hashes, session
-- tokens or 2FA secrets.

-- Migration 0001 revoked the public schema from PUBLIC; like the other service roles, centrava_auth
-- needs USAGE to see the tables it is granted below.
GRANT USAGE ON SCHEMA public TO centrava_auth;
--> statement-breakpoint

-- users, sessions, accounts, verifications and two_factors belong to a person, not to a tenant:
-- no row-level security, and only centrava_auth has privileges on them.
GRANT SELECT, INSERT ON users TO centrava_auth;
--> statement-breakpoint
GRANT UPDATE (name, image, email_verified, two_factor_enabled, updated_at) ON users TO centrava_auth;
--> statement-breakpoint
GRANT SELECT, INSERT, DELETE ON sessions TO centrava_auth;
--> statement-breakpoint
GRANT UPDATE (expires_at, updated_at, active_organization_id, ip_address, user_agent) ON sessions TO centrava_auth;
--> statement-breakpoint
GRANT SELECT, INSERT ON accounts TO centrava_auth;
--> statement-breakpoint
GRANT UPDATE (password, updated_at) ON accounts TO centrava_auth;
--> statement-breakpoint
GRANT SELECT, INSERT, DELETE ON verifications TO centrava_auth;
--> statement-breakpoint
GRANT UPDATE (value, expires_at, updated_at) ON verifications TO centrava_auth;
--> statement-breakpoint
GRANT SELECT, INSERT, DELETE ON two_factors TO centrava_auth;
--> statement-breakpoint
GRANT UPDATE (secret, backup_codes, verified, failed_verification_count, locked_until) ON two_factors TO centrava_auth;
--> statement-breakpoint

-- Organizations: Better Auth creates them and may change Better Auth's own columns. Our settings
-- (mainnet_enabled, require_2fa) are changed only through our own audited endpoints. Organizations
-- are never deleted: ledger and evidence rows reference them.
GRANT SELECT, INSERT ON organizations TO centrava_auth;
--> statement-breakpoint
GRANT UPDATE (name, slug, logo, metadata) ON organizations TO centrava_auth;
--> statement-breakpoint

-- members and invitations are tenant data: the same tenant policy as organizations, forced. The API
-- (centrava_app) may read its own organization's rows to resolve a member's role (P5-T03).
-- Removing members arrives with member management (P5-T12) and its own rules.
ALTER TABLE members ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE members FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON members
  USING (organization_id = app_current_org_id())
  WITH CHECK (organization_id = app_current_org_id());
--> statement-breakpoint
GRANT SELECT, INSERT ON members TO centrava_auth;
--> statement-breakpoint
GRANT UPDATE (role) ON members TO centrava_auth;
--> statement-breakpoint
GRANT SELECT ON members TO centrava_app, centrava_readonly;
--> statement-breakpoint
ALTER TABLE invitations ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE invitations FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON invitations
  USING (organization_id = app_current_org_id())
  WITH CHECK (organization_id = app_current_org_id());
--> statement-breakpoint
GRANT SELECT, INSERT ON invitations TO centrava_auth;
--> statement-breakpoint
GRANT UPDATE (status) ON invitations TO centrava_auth;
--> statement-breakpoint
GRANT SELECT ON invitations TO centrava_app, centrava_readonly;
--> statement-breakpoint

-- Sessions slide forward while used (7 days idle), but never past 30 days after they were created
-- (absolute timeout). Enforced here so no code path can extend a session beyond it: a session read
-- after its expires_at is rejected by Better Auth.
CREATE FUNCTION public.cap_session_lifetime() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog
AS $$
DECLARE
  started timestamptz := CASE WHEN TG_OP = 'UPDATE' THEN OLD.created_at ELSE NEW.created_at END;
BEGIN
  NEW.created_at := started;
  NEW.expires_at := LEAST(NEW.expires_at, started + interval '30 days');
  RETURN NEW;
END;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.cap_session_lifetime() FROM PUBLIC;
--> statement-breakpoint
CREATE TRIGGER sessions_cap_lifetime BEFORE INSERT OR UPDATE ON sessions
  FOR EACH ROW EXECUTE FUNCTION public.cap_session_lifetime();
