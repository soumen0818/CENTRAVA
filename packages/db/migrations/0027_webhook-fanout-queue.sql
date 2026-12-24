-- Fan-out queue for webhooks (P6-T04, webhooks.md §1): one row per outbox event not yet turned into
-- deliveries. Rules, trigger and grants are in 0028.
CREATE TABLE "webhook_fanout_queue" (
	"event_id" uuid PRIMARY KEY NOT NULL,
	"org_id" uuid NOT NULL,
	"environment" "environment" NOT NULL,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
-- outbox_events is under FORCE ROW LEVEL SECURITY, which also applies to the query PostgreSQL runs
-- to validate a new foreign key (verification log V33): lifted for that one statement.
ALTER TABLE "outbox_events" NO FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "webhook_fanout_queue" ADD CONSTRAINT "webhook_fanout_queue_event_fk" FOREIGN KEY ("org_id","environment","event_id") REFERENCES "public"."outbox_events"("org_id","environment","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "outbox_events" FORCE ROW LEVEL SECURITY;
