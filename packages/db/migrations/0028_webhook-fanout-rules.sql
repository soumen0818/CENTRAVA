-- Fan-out queue rules (P6-T04, webhooks.md §1, data-model.md §5).
--
-- Every outbox event gets a queue row in the same transaction, from a trigger, so every write path
-- (the processor's TX2 as centrava_system, the API as centrava_app, and any added later) is
-- covered and an event can never be committed without being queued. The worker (centrava_system)
-- claims rows with FOR UPDATE SKIP LOCKED, inserts the deliveries and deletes the rows in one
-- transaction; the unique key on webhook_deliveries (event_id, endpoint_id) makes a repeat harmless.
--
-- The trigger runs as the inserting role (not SECURITY DEFINER): centrava_app inserts under its
-- tenant context, which the row-level security policy checks, and centrava_system bypasses
-- row-level security. It also wakes the worker; a notification is delivered only if the
-- transaction commits, and identical ones in one transaction are sent once.

ALTER TABLE webhook_fanout_queue ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE webhook_fanout_queue FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON webhook_fanout_queue
  USING (org_id = app_current_org_id() AND environment = app_current_environment())
  WITH CHECK (org_id = app_current_org_id() AND environment = app_current_environment());
--> statement-breakpoint

-- Queue rows are written only through the trigger; centrava_app cannot read or remove them.
GRANT INSERT ON webhook_fanout_queue TO centrava_app;
--> statement-breakpoint
GRANT SELECT, INSERT, DELETE ON webhook_fanout_queue TO centrava_system;
--> statement-breakpoint
-- SELECT … FOR UPDATE SKIP LOCKED needs UPDATE on at least one column (verification log V75); the
-- worker never updates queue rows, it only locks and deletes them.
GRANT UPDATE (created_at) ON webhook_fanout_queue TO centrava_system;
--> statement-breakpoint
GRANT SELECT ON webhook_fanout_queue TO centrava_readonly;
--> statement-breakpoint

CREATE FUNCTION public.queue_webhook_fanout() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog
AS $$
BEGIN
  INSERT INTO public.webhook_fanout_queue (event_id, org_id, environment)
  VALUES (NEW.id, NEW.org_id, NEW.environment);
  PERFORM pg_notify('webhook_fanout', '');
  RETURN NULL;
END;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.queue_webhook_fanout() FROM PUBLIC;
--> statement-breakpoint
CREATE TRIGGER outbox_events_queue_webhook_fanout
  AFTER INSERT ON outbox_events
  FOR EACH ROW
  EXECUTE FUNCTION public.queue_webhook_fanout();
