CREATE TYPE "public"."attribution_status" AS ENUM('attributed', 'unmatched', 'manually_attributed');--> statement-breakpoint
CREATE TYPE "public"."chain_event_status" AS ENUM('pending', 'processed', 'ignored', 'failed');--> statement-breakpoint
CREATE TYPE "public"."chain_event_type" AS ENUM('contract', 'system');--> statement-breakpoint
CREATE TYPE "public"."chain_status" AS ENUM('observed', 'confirmed');--> statement-breakpoint
CREATE TYPE "public"."outflow_classification" AS ENUM('unclassified', 'customer_withdrawal', 'treasury', 'refund');--> statement-breakpoint
CREATE TYPE "public"."posting_status" AS ENUM('posted', 'failed');--> statement-breakpoint
CREATE TYPE "public"."reconciliation_status" AS ENUM('unreconciled', 'reconciled', 'discrepancy');--> statement-breakpoint
CREATE TYPE "public"."replay_status" AS ENUM('pending', 'running', 'completed', 'failed');--> statement-breakpoint
CREATE TYPE "public"."routing_kind" AS ENUM('u64', 'text', 'bytes', 'none');--> statement-breakpoint
CREATE TYPE "public"."stream_source" AS ENUM('rpc_events', 'ledger_meta');--> statement-breakpoint
CREATE TYPE "public"."stream_status" AS ENUM('running', 'halted_gap', 'halted_reset', 'halted_error', 'paused');--> statement-breakpoint
CREATE TYPE "public"."unmatched_reason" AS ENUM('no_routing_id', 'unknown_routing_id', 'address_disabled', 'unsupported_memo_type');--> statement-breakpoint
CREATE TABLE "chain_events" (
	"id" uuid PRIMARY KEY NOT NULL,
	"network" "network" NOT NULL,
	"network_epoch" integer DEFAULT 1 NOT NULL,
	"stream_id" uuid NOT NULL,
	"event_id" text NOT NULL,
	"ledger" integer NOT NULL,
	"ledger_closed_at" timestamp (3) with time zone NOT NULL,
	"tx_hash" text NOT NULL,
	"operation_index" integer NOT NULL,
	"event_index" integer NOT NULL,
	"contract_id" text NOT NULL,
	"event_type" "chain_event_type" NOT NULL,
	"topics_xdr" text[] NOT NULL,
	"value_xdr" text NOT NULL,
	"processing_status" "chain_event_status" DEFAULT 'pending' NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"last_error" text,
	"decoder_version" smallint,
	"processed_at" timestamp (3) with time zone,
	"ingested_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "chain_events_event_id_unique" UNIQUE("network","network_epoch","event_id"),
	CONSTRAINT "chain_events_id_network_unique" UNIQUE("id","network","network_epoch"),
	CONSTRAINT "chain_events_network_epoch_check" CHECK ("chain_events"."network_epoch" >= 1),
	CONSTRAINT "chain_events_event_id_check" CHECK ("chain_events"."event_id" ~ '^[0-9]{19}-[0-9]{10}$'),
	CONSTRAINT "chain_events_tx_hash_check" CHECK ("chain_events"."tx_hash" ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "chain_events_position_check" CHECK ("chain_events"."ledger" >= 1 AND "chain_events"."operation_index" >= 0 AND "chain_events"."event_index" >= 0 AND "chain_events"."attempts" >= 0),
	CONSTRAINT "chain_events_processed_check" CHECK ("chain_events"."processing_status" IN ('pending', 'failed')
        OR ("chain_events"."processed_at" IS NOT NULL AND "chain_events"."decoder_version" IS NOT NULL))
);
--> statement-breakpoint
CREATE TABLE "deposits" (
	"id" uuid PRIMARY KEY NOT NULL,
	"org_id" uuid NOT NULL,
	"environment" "environment" NOT NULL,
	"network" "network" NOT NULL,
	"network_epoch" integer DEFAULT 1 NOT NULL,
	"destination_id" uuid NOT NULL,
	"chain_event_id" uuid NOT NULL,
	"tx_hash" text NOT NULL,
	"operation_index" integer NOT NULL,
	"event_index" integer NOT NULL,
	"ledger_seq" integer NOT NULL,
	"ledger_closed_at" timestamp (3) with time zone NOT NULL,
	"asset_id" uuid NOT NULL,
	"amount" numeric(39, 0) NOT NULL,
	"chain_status" "chain_status" NOT NULL,
	"posting_status" "posting_status" NOT NULL,
	"reconciliation_status" "reconciliation_status" DEFAULT 'unreconciled' NOT NULL,
	"journal_entry_id" uuid,
	"decoder_version" smallint NOT NULL,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"deposit_address_id" uuid,
	"customer_id" uuid,
	"from_address" text,
	"to_address" text NOT NULL,
	"routing_kind" "routing_kind" NOT NULL,
	"routing_value" text,
	"attribution_status" "attribution_status" NOT NULL,
	"unmatched_reason" "unmatched_reason",
	CONSTRAINT "deposits_event_unique" UNIQUE("network","network_epoch","tx_hash","operation_index","event_index","destination_id"),
	CONSTRAINT "deposits_chain_event_unique" UNIQUE("chain_event_id","destination_id"),
	CONSTRAINT "deposits_tenant_id_unique" UNIQUE("org_id","environment","id"),
	CONSTRAINT "deposits_amount_check" CHECK ("deposits"."amount" BETWEEN 1 AND 170141183460469231731687303715884105727),
	CONSTRAINT "deposits_position_check" CHECK ("deposits"."ledger_seq" >= 1 AND "deposits"."operation_index" >= 0 AND "deposits"."event_index" >= 0 AND "deposits"."decoder_version" >= 1),
	CONSTRAINT "deposits_posted_check" CHECK (("deposits"."posting_status" = 'posted') = ("deposits"."journal_entry_id" IS NOT NULL)),
	CONSTRAINT "deposits_routing_check" CHECK (("deposits"."routing_kind" = 'none') = ("deposits"."routing_value" IS NULL)),
	CONSTRAINT "deposits_attribution_check" CHECK (CASE "deposits"."attribution_status"
        WHEN 'attributed' THEN "deposits"."customer_id" IS NOT NULL AND "deposits"."deposit_address_id" IS NOT NULL
          AND "deposits"."routing_kind" = 'u64' AND "deposits"."unmatched_reason" IS NULL
        WHEN 'unmatched' THEN "deposits"."customer_id" IS NULL AND "deposits"."unmatched_reason" IS NOT NULL
        WHEN 'manually_attributed' THEN "deposits"."customer_id" IS NOT NULL AND "deposits"."unmatched_reason" IS NOT NULL
        ELSE false
      END),
	CONSTRAINT "deposits_unmatched_reason_check" CHECK ("deposits"."unmatched_reason" IS NULL OR CASE "deposits"."unmatched_reason"
        WHEN 'no_routing_id' THEN "deposits"."routing_kind" = 'none' AND "deposits"."deposit_address_id" IS NULL
        WHEN 'unknown_routing_id' THEN "deposits"."routing_kind" = 'u64' AND "deposits"."deposit_address_id" IS NULL
        WHEN 'address_disabled' THEN "deposits"."routing_kind" = 'u64' AND "deposits"."deposit_address_id" IS NOT NULL
        WHEN 'unsupported_memo_type' THEN "deposits"."routing_kind" IN ('text', 'bytes') AND "deposits"."deposit_address_id" IS NULL
        ELSE false
      END)
);
--> statement-breakpoint
CREATE TABLE "indexer_streams" (
	"id" uuid PRIMARY KEY NOT NULL,
	"network" "network" NOT NULL,
	"network_epoch" integer DEFAULT 1 NOT NULL,
	"source" "stream_source" NOT NULL,
	"destination_group" integer NOT NULL,
	"cursor" text,
	"cursor_ledger" integer,
	"status" "stream_status" DEFAULT 'running' NOT NULL,
	"range_start" integer,
	"range_end" integer,
	"updated_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "indexer_streams_id_network_unique" UNIQUE("id","network","network_epoch"),
	CONSTRAINT "indexer_streams_network_epoch_check" CHECK ("indexer_streams"."network_epoch" >= 1),
	CONSTRAINT "indexer_streams_group_check" CHECK ("indexer_streams"."destination_group" >= 0),
	CONSTRAINT "indexer_streams_cursor_check" CHECK (("indexer_streams"."cursor" IS NULL) = ("indexer_streams"."cursor_ledger" IS NULL)),
	CONSTRAINT "indexer_streams_range_check" CHECK (("indexer_streams"."range_start" IS NULL AND "indexer_streams"."range_end" IS NULL)
        OR ("indexer_streams"."range_start" IS NOT NULL AND "indexer_streams"."range_end" IS NOT NULL AND "indexer_streams"."range_start" BETWEEN 1 AND "indexer_streams"."range_end"))
);
--> statement-breakpoint
CREATE TABLE "outflows" (
	"id" uuid PRIMARY KEY NOT NULL,
	"org_id" uuid NOT NULL,
	"environment" "environment" NOT NULL,
	"network" "network" NOT NULL,
	"network_epoch" integer DEFAULT 1 NOT NULL,
	"destination_id" uuid NOT NULL,
	"chain_event_id" uuid NOT NULL,
	"tx_hash" text NOT NULL,
	"operation_index" integer NOT NULL,
	"event_index" integer NOT NULL,
	"ledger_seq" integer NOT NULL,
	"ledger_closed_at" timestamp (3) with time zone NOT NULL,
	"asset_id" uuid NOT NULL,
	"amount" numeric(39, 0) NOT NULL,
	"chain_status" "chain_status" NOT NULL,
	"posting_status" "posting_status" NOT NULL,
	"reconciliation_status" "reconciliation_status" DEFAULT 'unreconciled' NOT NULL,
	"journal_entry_id" uuid,
	"decoder_version" smallint NOT NULL,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"from_address" text NOT NULL,
	"to_address" text,
	"classification_status" "outflow_classification" DEFAULT 'unclassified' NOT NULL,
	"classified_by" uuid,
	"classified_at" timestamp (3) with time zone,
	CONSTRAINT "outflows_event_unique" UNIQUE("network","network_epoch","tx_hash","operation_index","event_index","destination_id"),
	CONSTRAINT "outflows_chain_event_unique" UNIQUE("chain_event_id","destination_id"),
	CONSTRAINT "outflows_tenant_id_unique" UNIQUE("org_id","environment","id"),
	CONSTRAINT "outflows_amount_check" CHECK ("outflows"."amount" BETWEEN 1 AND 170141183460469231731687303715884105727),
	CONSTRAINT "outflows_position_check" CHECK ("outflows"."ledger_seq" >= 1 AND "outflows"."operation_index" >= 0 AND "outflows"."event_index" >= 0 AND "outflows"."decoder_version" >= 1),
	CONSTRAINT "outflows_posted_check" CHECK (("outflows"."posting_status" = 'posted') = ("outflows"."journal_entry_id" IS NOT NULL)),
	CONSTRAINT "outflows_classified_check" CHECK (("outflows"."classification_status" = 'unclassified') = ("outflows"."classified_at" IS NULL))
);
--> statement-breakpoint
CREATE TABLE "replay_requests" (
	"id" uuid PRIMARY KEY NOT NULL,
	"network" "network" NOT NULL,
	"network_epoch" integer DEFAULT 1 NOT NULL,
	"ledger_from" integer NOT NULL,
	"ledger_to" integer NOT NULL,
	"destination_id" uuid,
	"requested_by" uuid NOT NULL,
	"reason" text NOT NULL,
	"status" "replay_status" DEFAULT 'pending' NOT NULL,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"completed_at" timestamp (3) with time zone,
	"affected_count" integer,
	CONSTRAINT "replay_requests_network_epoch_check" CHECK ("replay_requests"."network_epoch" >= 1),
	CONSTRAINT "replay_requests_range_check" CHECK ("replay_requests"."ledger_from" BETWEEN 1 AND "replay_requests"."ledger_to"),
	CONSTRAINT "replay_requests_reason_check" CHECK ("replay_requests"."reason" ~ '[^[:space:]]'),
	CONSTRAINT "replay_requests_completed_check" CHECK (("replay_requests"."status" IN ('completed', 'failed')) = ("replay_requests"."completed_at" IS NOT NULL))
);
--> statement-breakpoint
-- Added by hand: ADD FOREIGN KEY checks the referenced rows as the owner, which FORCE ROW LEVEL
-- SECURITY would refuse (no tenant context). FORCE comes back at the end of this migration; both
-- happen in one transaction, so no other session ever sees the tables without it.
ALTER TABLE "customers" NO FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "deposit_addresses" NO FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "destination_assets" NO FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "destinations" NO FORCE ROW LEVEL SECURITY;--> statement-breakpoint
-- Moved up by hand: the deposits foreign keys below need these two constraints.
ALTER TABLE "deposit_addresses" ADD CONSTRAINT "deposit_addresses_id_destination_unique" UNIQUE("id","destination_id");--> statement-breakpoint
ALTER TABLE "deposit_addresses" ADD CONSTRAINT "deposit_addresses_id_customer_unique" UNIQUE("id","customer_id");--> statement-breakpoint
ALTER TABLE "chain_events" ADD CONSTRAINT "chain_events_stream_fk" FOREIGN KEY ("stream_id","network","network_epoch") REFERENCES "public"."indexer_streams"("id","network","network_epoch") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "deposits" ADD CONSTRAINT "deposits_destination_fk" FOREIGN KEY ("org_id","environment","destination_id") REFERENCES "public"."destinations"("org_id","environment","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "deposits" ADD CONSTRAINT "deposits_destination_network_fk" FOREIGN KEY ("destination_id","network","network_epoch") REFERENCES "public"."destinations"("id","network","network_epoch") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "deposits" ADD CONSTRAINT "deposits_allowed_asset_fk" FOREIGN KEY ("destination_id","asset_id") REFERENCES "public"."destination_assets"("destination_id","asset_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "deposits" ADD CONSTRAINT "deposits_chain_event_fk" FOREIGN KEY ("chain_event_id","network","network_epoch") REFERENCES "public"."chain_events"("id","network","network_epoch") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "deposits" ADD CONSTRAINT "deposits_customer_fk" FOREIGN KEY ("org_id","environment","customer_id") REFERENCES "public"."customers"("org_id","environment","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "deposits" ADD CONSTRAINT "deposits_address_fk" FOREIGN KEY ("deposit_address_id","destination_id") REFERENCES "public"."deposit_addresses"("id","destination_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "deposits" ADD CONSTRAINT "deposits_address_owner_fk" FOREIGN KEY ("deposit_address_id","customer_id") REFERENCES "public"."deposit_addresses"("id","customer_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "outflows" ADD CONSTRAINT "outflows_destination_fk" FOREIGN KEY ("org_id","environment","destination_id") REFERENCES "public"."destinations"("org_id","environment","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "outflows" ADD CONSTRAINT "outflows_destination_network_fk" FOREIGN KEY ("destination_id","network","network_epoch") REFERENCES "public"."destinations"("id","network","network_epoch") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "outflows" ADD CONSTRAINT "outflows_allowed_asset_fk" FOREIGN KEY ("destination_id","asset_id") REFERENCES "public"."destination_assets"("destination_id","asset_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "outflows" ADD CONSTRAINT "outflows_chain_event_fk" FOREIGN KEY ("chain_event_id","network","network_epoch") REFERENCES "public"."chain_events"("id","network","network_epoch") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "replay_requests" ADD CONSTRAINT "replay_requests_destination_fk" FOREIGN KEY ("destination_id","network","network_epoch") REFERENCES "public"."destinations"("id","network","network_epoch") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "chain_events_pending_idx" ON "chain_events" USING btree ("network","network_epoch","ledger","event_id") WHERE "chain_events"."processing_status" = 'pending';--> statement-breakpoint
CREATE INDEX "chain_events_ledger_idx" ON "chain_events" USING btree ("network","network_epoch","ledger");--> statement-breakpoint
CREATE INDEX "deposits_reconciliation_idx" ON "deposits" USING btree ("destination_id","asset_id","ledger_seq");--> statement-breakpoint
CREATE INDEX "deposits_customer_idx" ON "deposits" USING btree ("org_id","environment","customer_id","id");--> statement-breakpoint
CREATE INDEX "deposits_address_idx" ON "deposits" USING btree ("deposit_address_id");--> statement-breakpoint
CREATE INDEX "deposits_unmatched_idx" ON "deposits" USING btree ("org_id","environment","id") WHERE "deposits"."attribution_status" = 'unmatched';--> statement-breakpoint
CREATE UNIQUE INDEX "indexer_streams_live_unique" ON "indexer_streams" USING btree ("network","network_epoch","source","destination_group") WHERE "indexer_streams"."range_start" IS NULL;--> statement-breakpoint
CREATE INDEX "outflows_reconciliation_idx" ON "outflows" USING btree ("destination_id","asset_id","ledger_seq");--> statement-breakpoint
ALTER TABLE "customers" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "deposit_addresses" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "destination_assets" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "destinations" FORCE ROW LEVEL SECURITY;
