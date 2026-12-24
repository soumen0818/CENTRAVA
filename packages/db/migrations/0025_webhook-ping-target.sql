-- Test pings (P6-T01, webhooks.md §5): a `webhook.ping` event names the one endpoint it goes to;
-- every other event has no endpoint and fans out to all subscribers. The foreign key is
-- tenant-safe (organization and environment must match the endpoint's).
ALTER TABLE "outbox_events" ADD COLUMN "endpoint_id" uuid;--> statement-breakpoint
-- outbox_events and webhook_endpoints are under FORCE ROW LEVEL SECURITY, which also applies to
-- the query PostgreSQL runs to validate a new foreign key (verification log V33). Lift FORCE for
-- that one statement, in this migration's transaction, and restore it right after.
ALTER TABLE "outbox_events" NO FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "webhook_endpoints" NO FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "outbox_events" ADD CONSTRAINT "outbox_events_endpoint_fk" FOREIGN KEY ("org_id","environment","endpoint_id") REFERENCES "public"."webhook_endpoints"("org_id","environment","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "outbox_events" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "webhook_endpoints" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "outbox_events" ADD CONSTRAINT "outbox_events_endpoint_check" CHECK (("outbox_events"."endpoint_id" IS NOT NULL) = ("outbox_events"."type" = 'webhook.ping'));
