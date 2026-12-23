-- Member management, invitations and organization settings through the API (P5-T12, data-model.md
-- §4.1, security-architecture.md §2). The API (centrava_app) now changes these rows itself, inside a
-- tenant transaction, so each change and its audit entry commit together and row-level security
-- keeps every write inside the caller's organization. Better Auth (centrava_auth) still creates
-- members when an invitee accepts.

-- Roles change and members leave; invitations are created and cancelled; two organization settings
-- (name, require_2fa) change. mainnet_enabled stays out of reach until mainnet exists (P12).
GRANT UPDATE (role), DELETE ON members TO centrava_app;
--> statement-breakpoint
GRANT INSERT, UPDATE (status) ON invitations TO centrava_app;
--> statement-breakpoint
GRANT UPDATE (name, require_2fa) ON organizations TO centrava_app;
--> statement-breakpoint

-- One lock per organization's member list. The API takes it before checking a role change or a
-- removal, and the trigger below takes it again (advisory locks are re-entrant within a
-- transaction), so two concurrent demotions of the last two owners run one after the other and the
-- second sees the first.
CREATE FUNCTION public.lock_organization_members(p_org uuid) RETURNS void
  LANGUAGE sql
  SET search_path = pg_catalog
AS $$
  SELECT pg_advisory_xact_lock(hashtextextended('centrava.members:' || p_org::text, 0));
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.lock_organization_members(uuid) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION public.lock_organization_members(uuid) TO centrava_app, centrava_auth;
--> statement-breakpoint

-- An organization always keeps at least one owner: nobody else can manage its members, and it can
-- never be deleted. The API refuses such a change with a clear error first; this trigger is the
-- backstop for every path, Better Auth's included. It runs as the caller (not SECURITY DEFINER):
-- centrava_app sees its own organization's members through row-level security, and centrava_auth
-- bypasses it, so the count is right for both.
CREATE FUNCTION public.members_keep_an_owner() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog
AS $$
BEGIN
  PERFORM public.lock_organization_members(OLD.organization_id);
  IF NOT EXISTS (
    SELECT 1 FROM public.members
    WHERE organization_id = OLD.organization_id AND role = 'owner'
  ) THEN
    RAISE EXCEPTION 'organization % must keep at least one owner', OLD.organization_id
      USING ERRCODE = 'integrity_constraint_violation', CONSTRAINT = 'members_last_owner';
  END IF;
  RETURN NULL;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER members_keep_an_owner
  AFTER UPDATE OF role OR DELETE ON members
  FOR EACH ROW
  WHEN (OLD.role = 'owner')
  EXECUTE FUNCTION public.members_keep_an_owner();
--> statement-breakpoint

-- The member list with each person's name, email and 2FA state. centrava_app cannot read users (an
-- identity table without row-level security, so a grant would show every user): this function
-- returns only the current tenant's members, and only those three user columns. Without a tenant
-- context app_current_org_id() raises an error, so it never returns anyone's members by accident;
-- the owner it runs as is also subject to FORCE ROW LEVEL SECURITY on members.
CREATE FUNCTION public.organization_members()
  RETURNS TABLE (
    id uuid,
    user_id uuid,
    role text,
    created_at timestamptz,
    email text,
    name text,
    two_factor_enabled boolean
  )
  LANGUAGE sql
  STABLE
  SECURITY DEFINER
  SET search_path = pg_catalog
AS $$
  SELECT m.id, m.user_id, m.role, m.created_at, u.email, u.name, u.two_factor_enabled
  FROM public.members m
  JOIN public.users u ON u.id = m.user_id
  WHERE m.organization_id = public.app_current_org_id();
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.organization_members() FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION public.organization_members() TO centrava_app, centrava_readonly;
