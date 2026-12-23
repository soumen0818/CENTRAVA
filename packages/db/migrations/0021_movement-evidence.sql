-- The evidence behind a tenant's deposits and outflows, for the API (P5-T10, `expand[]=evidence`).
--
-- centrava_app may not read chain_events (migration 0005): the table holds every watched event of
-- every tenant, and reading it would show which addresses other organizations watch. This
-- function, run as the owner, returns only the stored events that a deposit or outflow of the
-- caller's tenant context points to; any other ID gives no row. The tenant check is explicit, so
-- it holds even for a role that bypasses row-level security. Without a tenant context
-- app_current_org_id() raises, so nothing is returned by accident.
CREATE FUNCTION public.movement_evidence(p_chain_event_ids uuid[])
  RETURNS TABLE (
    chain_event_id uuid,
    event_id text,
    contract_id text,
    event_type public.chain_event_type,
    topics_xdr text[],
    value_xdr text
  )
  LANGUAGE sql
  STABLE
  SECURITY DEFINER
  SET search_path = pg_catalog
AS $$
  SELECT e.id, e.event_id, e.contract_id, e.event_type, e.topics_xdr, e.value_xdr
    FROM public.chain_events e
   WHERE e.id = ANY (p_chain_event_ids)
     AND (
       EXISTS (
         SELECT 1 FROM public.deposits d
          WHERE d.chain_event_id = e.id
            AND d.org_id = public.app_current_org_id()
            AND d.environment = public.app_current_environment()
       )
       OR EXISTS (
         SELECT 1 FROM public.outflows o
          WHERE o.chain_event_id = e.id
            AND o.org_id = public.app_current_org_id()
            AND o.environment = public.app_current_environment()
       )
     );
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.movement_evidence(uuid[]) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION public.movement_evidence(uuid[]) TO centrava_app;
