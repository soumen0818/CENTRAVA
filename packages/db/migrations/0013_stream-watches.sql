CREATE TYPE "public"."stream_watch_status" AS ENUM('catching_up', 'watching');--> statement-breakpoint
CREATE TABLE "stream_watches" (
	"id" uuid PRIMARY KEY NOT NULL,
	"network" "network" NOT NULL,
	"network_epoch" integer DEFAULT 1 NOT NULL,
	"stream_id" uuid NOT NULL,
	"destination_id" uuid NOT NULL,
	"address" text NOT NULL,
	"watch_from_ledger" integer,
	"status" "stream_watch_status" DEFAULT 'catching_up' NOT NULL,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "stream_watches_destination_unique" UNIQUE("destination_id"),
	CONSTRAINT "stream_watches_address_check" CHECK ("stream_watches"."address" ~ '^[CG][A-Z2-7]{55}$'),
	CONSTRAINT "stream_watches_watch_from_ledger_check" CHECK ("stream_watches"."watch_from_ledger" IS NULL OR "stream_watches"."watch_from_ledger" >= 1)
);
--> statement-breakpoint
ALTER TABLE "destinations" ADD COLUMN "watch_from_ledger" integer;--> statement-breakpoint
ALTER TABLE "stream_watches" ADD CONSTRAINT "stream_watches_stream_fk" FOREIGN KEY ("stream_id","network","network_epoch") REFERENCES "public"."indexer_streams"("id","network","network_epoch") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
-- destinations is under FORCE ROW LEVEL SECURITY, which also applies to the query PostgreSQL runs
-- to validate a new foreign key (verification log V33). Lift FORCE for that one statement, in this
-- same transaction.
ALTER TABLE "destinations" NO FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "stream_watches" ADD CONSTRAINT "stream_watches_destination_fk" FOREIGN KEY ("destination_id","network","network_epoch") REFERENCES "public"."destinations"("id","network","network_epoch") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "destinations" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE INDEX "stream_watches_stream_idx" ON "stream_watches" USING btree ("stream_id");--> statement-breakpoint
ALTER TABLE "destinations" ADD CONSTRAINT "destinations_watch_from_ledger_check" CHECK ("destinations"."watch_from_ledger" IS NULL OR "destinations"."watch_from_ledger" >= 1);