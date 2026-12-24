-- Webhook endpoint secret rotation with an overlap window (P6-T01, webhooks.md §3,
-- security-architecture.md §3). centrava_app may write the encrypted secret columns but never read
-- them (0009), so it cannot copy the current secret into previous_secret_ciphertext itself. This
-- function does that one copy, and nothing else: it returns no secret, works only on the current
-- tenant's rows (app_current_org_id() raises an error without a tenant context, and the owner it
-- runs as is also subject to FORCE ROW LEVEL SECURITY on webhook_endpoints), and refuses archived
-- endpoints.
--
-- p_previous_expires_at NULL ends the old secret at once; otherwise the old secret stays valid
-- until then and the worker signs with both. Rotating again inside a window drops the oldest
-- secret: at most two are ever valid.
--
-- Returns true when the endpoint was rotated, NULL when there is no such (non-archived) endpoint.
CREATE FUNCTION public.rotate_webhook_endpoint_secret(
  p_endpoint uuid,
  p_secret_ciphertext bytea,
  p_previous_expires_at timestamptz
) RETURNS boolean
  LANGUAGE sql
  VOLATILE
  SECURITY DEFINER
  SET search_path = pg_catalog
AS $$
  UPDATE public.webhook_endpoints
  SET previous_secret_ciphertext = CASE WHEN p_previous_expires_at IS NULL THEN NULL ELSE secret_ciphertext END,
      previous_secret_expires_at = p_previous_expires_at,
      secret_ciphertext = p_secret_ciphertext,
      updated_at = now()
  WHERE id = p_endpoint
    AND org_id = public.app_current_org_id()
    AND environment = public.app_current_environment()
    AND status <> 'archived'
  RETURNING true;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.rotate_webhook_endpoint_secret(uuid, bytea, timestamptz) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION public.rotate_webhook_endpoint_secret(uuid, bytea, timestamptz) TO centrava_app;
