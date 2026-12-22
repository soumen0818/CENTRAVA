CREATE TYPE "public"."exception_action" AS ENUM('opened', 'commented', 'status_changed', 'linked');--> statement-breakpoint
CREATE TYPE "public"."exception_severity" AS ENUM('info', 'warning', 'critical');--> statement-breakpoint
CREATE TYPE "public"."exception_status" AS ENUM('open', 'investigating', 'resolved', 'dismissed');--> statement-breakpoint
CREATE TYPE "public"."exception_type" AS ENUM('unmatched_deposit', 'unsupported_asset', 'decode_failed', 'indexer_gap', 'indexer_reset', 'reconciliation_discrepancy', 'posting_failed', 'webhook_dead_letter', 'replay_divergence', 'clawback');--> statement-breakpoint
CREATE TYPE "public"."idempotency_status" AS ENUM('in_progress', 'completed');--> statement-breakpoint
CREATE TYPE "public"."reconciliation_item_status" AS ENUM('matched', 'discrepancy');--> statement-breakpoint
CREATE TYPE "public"."reconciliation_run_status" AS ENUM('running', 'matched', 'discrepancy', 'incomplete', 'failed');--> statement-breakpoint
CREATE TYPE "public"."webhook_delivery_status" AS ENUM('pending', 'succeeded', 'failed_retrying', 'failed', 'dead');--> statement-breakpoint
CREATE TYPE "public"."webhook_endpoint_status" AS ENUM('enabled', 'disabled', 'auto_disabled', 'archived');--> statement-breakpoint
CREATE TABLE "api_keys" (
	"id" uuid PRIMARY KEY NOT NULL,
	"org_id" uuid NOT NULL,
	"environment" "environment" NOT NULL,
	"name" text NOT NULL,
	"prefix" text NOT NULL,
	"secret_hash" "bytea" NOT NULL,
	"pepper_version" smallint NOT NULL,
	"last4" text NOT NULL,
	"permissions" text[] NOT NULL,
	"created_by" uuid NOT NULL,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"last_used_at" timestamp (3) with time zone,
	"expires_at" timestamp (3) with time zone,
	"revoked_at" timestamp (3) with time zone,
	"revoked_by" uuid,
	CONSTRAINT "api_keys_prefix_unique" UNIQUE("prefix"),
	CONSTRAINT "api_keys_tenant_id_unique" UNIQUE("org_id","environment","id"),
	CONSTRAINT "api_keys_name_check" CHECK (char_length("api_keys"."name") BETWEEN 1 AND 100 AND "api_keys"."name" ~ '[^[:space:]]'),
	CONSTRAINT "api_keys_prefix_check" CHECK ("api_keys"."prefix" ~ '^ck_(test|live)_[0-9A-Za-z]{8}$'
        AND ("api_keys"."prefix" LIKE 'ck\_live\_%') = ("api_keys"."environment" = 'mainnet')),
	CONSTRAINT "api_keys_secret_hash_check" CHECK (octet_length("api_keys"."secret_hash") = 32),
	CONSTRAINT "api_keys_pepper_version_check" CHECK ("api_keys"."pepper_version" >= 1),
	CONSTRAINT "api_keys_last4_check" CHECK (char_length("api_keys"."last4") = 4),
	CONSTRAINT "api_keys_permissions_check" CHECK (cardinality("api_keys"."permissions") >= 1),
	CONSTRAINT "api_keys_expires_check" CHECK ("api_keys"."expires_at" IS NULL OR "api_keys"."expires_at" > "api_keys"."created_at"),
	CONSTRAINT "api_keys_revoked_check" CHECK (("api_keys"."revoked_at" IS NULL) = ("api_keys"."revoked_by" IS NULL))
);
--> statement-breakpoint
CREATE TABLE "audit_logs" (
	"id" uuid PRIMARY KEY NOT NULL,
	"org_id" uuid NOT NULL,
	"environment" "environment",
	"actor_type" "actor_type" NOT NULL,
	"actor_id" uuid,
	"actor_label" text NOT NULL,
	"action" text NOT NULL,
	"target_type" text,
	"target_id" uuid,
	"request_id" text,
	"ip" "inet",
	"user_agent" text,
	"metadata" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "audit_logs_actor_check" CHECK (("audit_logs"."actor_type" = 'system') = ("audit_logs"."actor_id" IS NULL)),
	CONSTRAINT "audit_logs_actor_label_check" CHECK (char_length("audit_logs"."actor_label") BETWEEN 1 AND 255),
	CONSTRAINT "audit_logs_action_check" CHECK ("audit_logs"."action" ~ '^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)+$'),
	CONSTRAINT "audit_logs_target_check" CHECK ("audit_logs"."target_id" IS NULL OR "audit_logs"."target_type" IS NOT NULL),
	CONSTRAINT "audit_logs_user_agent_check" CHECK ("audit_logs"."user_agent" IS NULL OR char_length("audit_logs"."user_agent") <= 1024),
	CONSTRAINT "audit_logs_metadata_check" CHECK (jsonb_typeof("audit_logs"."metadata") = 'object')
);
--> statement-breakpoint
CREATE TABLE "exception_events" (
	"id" uuid PRIMARY KEY NOT NULL,
	"org_id" uuid NOT NULL,
	"environment" "environment" NOT NULL,
	"exception_id" uuid NOT NULL,
	"actor_type" "actor_type" NOT NULL,
	"actor_id" uuid,
	"action" "exception_action" NOT NULL,
	"status" "exception_status",
	"note" text,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "exception_events_actor_check" CHECK (("exception_events"."actor_type" = 'system') = ("exception_events"."actor_id" IS NULL)),
	CONSTRAINT "exception_events_status_check" CHECK (("exception_events"."action" = 'status_changed') = ("exception_events"."status" IS NOT NULL)),
	CONSTRAINT "exception_events_note_check" CHECK ("exception_events"."action" <> 'commented' OR ("exception_events"."note" IS NOT NULL AND "exception_events"."note" ~ '[^[:space:]]'))
);
--> statement-breakpoint
CREATE TABLE "exceptions" (
	"id" uuid PRIMARY KEY NOT NULL,
	"org_id" uuid NOT NULL,
	"environment" "environment" NOT NULL,
	"type" "exception_type" NOT NULL,
	"severity" "exception_severity" NOT NULL,
	"status" "exception_status" DEFAULT 'open' NOT NULL,
	"subject_type" text,
	"subject_id" uuid,
	"title" text NOT NULL,
	"details" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"dedupe_key" text NOT NULL,
	"opened_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"resolved_at" timestamp (3) with time zone,
	"resolved_by" uuid,
	"resolution_note" text,
	CONSTRAINT "exceptions_tenant_id_unique" UNIQUE("org_id","environment","id"),
	CONSTRAINT "exceptions_subject_check" CHECK (("exceptions"."subject_type" IS NULL) = ("exceptions"."subject_id" IS NULL)),
	CONSTRAINT "exceptions_title_check" CHECK ("exceptions"."title" ~ '[^[:space:]]'),
	CONSTRAINT "exceptions_dedupe_key_check" CHECK (char_length("exceptions"."dedupe_key") BETWEEN 1 AND 255),
	CONSTRAINT "exceptions_details_check" CHECK (jsonb_typeof("exceptions"."details") = 'object'),
	CONSTRAINT "exceptions_resolution_check" CHECK (("exceptions"."status" IN ('resolved', 'dismissed')) = ("exceptions"."resolved_at" IS NOT NULL)
        AND ("exceptions"."resolved_at" IS NULL OR coalesce("exceptions"."resolution_note", '') ~ '[^[:space:]]'))
);
--> statement-breakpoint
CREATE TABLE "idempotency_keys" (
	"org_id" uuid NOT NULL,
	"environment" "environment" NOT NULL,
	"key" text NOT NULL,
	"request_fingerprint" "bytea" NOT NULL,
	"method" text NOT NULL,
	"path" text NOT NULL,
	"status" "idempotency_status" DEFAULT 'in_progress' NOT NULL,
	"response_status" smallint,
	"response_body" jsonb,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"expires_at" timestamp (3) with time zone DEFAULT now() + interval '24 hours' NOT NULL,
	CONSTRAINT "idempotency_keys_pk" PRIMARY KEY("org_id","environment","key"),
	CONSTRAINT "idempotency_keys_key_check" CHECK (char_length("idempotency_keys"."key") BETWEEN 1 AND 255),
	CONSTRAINT "idempotency_keys_fingerprint_check" CHECK (octet_length("idempotency_keys"."request_fingerprint") = 32),
	CONSTRAINT "idempotency_keys_method_check" CHECK ("idempotency_keys"."method" IN ('POST', 'PUT', 'PATCH', 'DELETE')),
	CONSTRAINT "idempotency_keys_path_check" CHECK ("idempotency_keys"."path" ~ '^/'),
	CONSTRAINT "idempotency_keys_completed_check" CHECK (("idempotency_keys"."status" = 'completed') = ("idempotency_keys"."response_status" IS NOT NULL AND "idempotency_keys"."response_body" IS NOT NULL)
        AND ("idempotency_keys"."response_status" IS NULL OR "idempotency_keys"."response_status" BETWEEN 100 AND 599)),
	CONSTRAINT "idempotency_keys_expires_check" CHECK ("idempotency_keys"."expires_at" > "idempotency_keys"."created_at")
);
--> statement-breakpoint
CREATE TABLE "outbox_events" (
	"id" uuid PRIMARY KEY NOT NULL,
	"org_id" uuid NOT NULL,
	"environment" "environment" NOT NULL,
	"type" text NOT NULL,
	"event_key" text NOT NULL,
	"api_version" text NOT NULL,
	"payload" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "outbox_events_event_key_unique" UNIQUE("event_key"),
	CONSTRAINT "outbox_events_tenant_id_unique" UNIQUE("org_id","environment","id"),
	CONSTRAINT "outbox_events_type_check" CHECK ("outbox_events"."type" ~ '^[a-z][a-z_]*\.[a-z][a-z_]*$'),
	CONSTRAINT "outbox_events_event_key_check" CHECK (char_length("outbox_events"."event_key") BETWEEN 1 AND 255),
	CONSTRAINT "outbox_events_api_version_check" CHECK ("outbox_events"."api_version" ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'),
	CONSTRAINT "outbox_events_payload_check" CHECK (jsonb_typeof("outbox_events"."payload") = 'object' AND octet_length("outbox_events"."payload"::text) <= 65536)
);
--> statement-breakpoint
CREATE TABLE "reconciliation_items" (
	"id" uuid PRIMARY KEY NOT NULL,
	"org_id" uuid NOT NULL,
	"environment" "environment" NOT NULL,
	"run_id" uuid NOT NULL,
	"destination_id" uuid NOT NULL,
	"asset_id" uuid NOT NULL,
	"snapshot_ledger" integer NOT NULL,
	"onchain_balance" numeric(39, 0) NOT NULL,
	"ledger_vault_balance" numeric(39, 0) NOT NULL,
	"diff" numeric(39, 0) GENERATED ALWAYS AS (onchain_balance - ledger_vault_balance) STORED NOT NULL,
	"customer_liability_total" numeric(39, 0) NOT NULL,
	"suspense_total" numeric(39, 0) NOT NULL,
	"unclassified_outflow_total" numeric(39, 0) NOT NULL,
	"identity_ok" boolean GENERATED ALWAYS AS (ledger_vault_balance = -(customer_liability_total + suspense_total) - unclassified_outflow_total) STORED NOT NULL,
	"sanity_flags" text[] DEFAULT '{}'::text[] NOT NULL,
	"status" "reconciliation_item_status" GENERATED ALWAYS AS (CASE WHEN onchain_balance = ledger_vault_balance
          AND ledger_vault_balance = -(customer_liability_total + suspense_total) - unclassified_outflow_total
          THEN 'matched'::public.reconciliation_item_status
          ELSE 'discrepancy'::public.reconciliation_item_status END) STORED NOT NULL,
	CONSTRAINT "reconciliation_items_scope_unique" UNIQUE("run_id","destination_id","asset_id"),
	CONSTRAINT "reconciliation_items_snapshot_check" CHECK ("reconciliation_items"."snapshot_ledger" >= 1),
	CONSTRAINT "reconciliation_items_onchain_check" CHECK ("reconciliation_items"."onchain_balance" >= 0)
);
--> statement-breakpoint
CREATE TABLE "reconciliation_runs" (
	"id" uuid PRIMARY KEY NOT NULL,
	"org_id" uuid NOT NULL,
	"environment" "environment" NOT NULL,
	"requested_by_type" "actor_type" NOT NULL,
	"requested_by" uuid,
	"scope" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"snapshot_ledger" integer,
	"status" "reconciliation_run_status" DEFAULT 'running' NOT NULL,
	"started_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"finished_at" timestamp (3) with time zone,
	CONSTRAINT "reconciliation_runs_tenant_id_unique" UNIQUE("org_id","environment","id"),
	CONSTRAINT "reconciliation_runs_requested_by_check" CHECK (("reconciliation_runs"."requested_by_type" = 'system') = ("reconciliation_runs"."requested_by" IS NULL)),
	CONSTRAINT "reconciliation_runs_scope_check" CHECK (jsonb_typeof("reconciliation_runs"."scope") = 'object'),
	CONSTRAINT "reconciliation_runs_snapshot_check" CHECK ("reconciliation_runs"."snapshot_ledger" IS NULL OR "reconciliation_runs"."snapshot_ledger" >= 1),
	CONSTRAINT "reconciliation_runs_finished_check" CHECK (("reconciliation_runs"."status" = 'running') = ("reconciliation_runs"."finished_at" IS NULL)
        AND ("reconciliation_runs"."status" IN ('running', 'failed', 'incomplete') OR "reconciliation_runs"."snapshot_ledger" IS NOT NULL))
);
--> statement-breakpoint
CREATE TABLE "webhook_attempts" (
	"id" uuid PRIMARY KEY NOT NULL,
	"org_id" uuid NOT NULL,
	"environment" "environment" NOT NULL,
	"delivery_id" uuid NOT NULL,
	"attempt_number" integer NOT NULL,
	"attempted_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"duration_ms" integer NOT NULL,
	"response_status" smallint,
	"response_body_excerpt" text,
	"error_code" text,
	CONSTRAINT "webhook_attempts_number_unique" UNIQUE("delivery_id","attempt_number"),
	CONSTRAINT "webhook_attempts_number_check" CHECK ("webhook_attempts"."attempt_number" >= 1 AND "webhook_attempts"."duration_ms" >= 0),
	CONSTRAINT "webhook_attempts_result_check" CHECK (("webhook_attempts"."response_status" IS NOT NULL OR "webhook_attempts"."error_code" IS NOT NULL)
        AND ("webhook_attempts"."response_status" IS NULL OR "webhook_attempts"."response_status" BETWEEN 100 AND 599)),
	CONSTRAINT "webhook_attempts_excerpt_check" CHECK ("webhook_attempts"."response_body_excerpt" IS NULL OR octet_length("webhook_attempts"."response_body_excerpt") <= 2048)
);
--> statement-breakpoint
CREATE TABLE "webhook_deliveries" (
	"id" uuid PRIMARY KEY NOT NULL,
	"org_id" uuid NOT NULL,
	"environment" "environment" NOT NULL,
	"event_id" uuid NOT NULL,
	"endpoint_id" uuid NOT NULL,
	"status" "webhook_delivery_status" DEFAULT 'pending' NOT NULL,
	"attempt_count" integer DEFAULT 0 NOT NULL,
	"next_attempt_at" timestamp (3) with time zone,
	"last_attempt_at" timestamp (3) with time zone,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "webhook_deliveries_event_endpoint_unique" UNIQUE("event_id","endpoint_id"),
	CONSTRAINT "webhook_deliveries_tenant_id_unique" UNIQUE("org_id","environment","id"),
	CONSTRAINT "webhook_deliveries_attempt_count_check" CHECK ("webhook_deliveries"."attempt_count" >= 0),
	CONSTRAINT "webhook_deliveries_schedule_check" CHECK (("webhook_deliveries"."status" IN ('pending', 'failed_retrying')) = ("webhook_deliveries"."next_attempt_at" IS NOT NULL))
);
--> statement-breakpoint
CREATE TABLE "webhook_endpoints" (
	"id" uuid PRIMARY KEY NOT NULL,
	"org_id" uuid NOT NULL,
	"environment" "environment" NOT NULL,
	"url" text NOT NULL,
	"description" text,
	"event_types" text[] DEFAULT '{}'::text[] NOT NULL,
	"status" "webhook_endpoint_status" DEFAULT 'enabled' NOT NULL,
	"secret_ciphertext" "bytea" NOT NULL,
	"previous_secret_ciphertext" "bytea",
	"previous_secret_expires_at" timestamp (3) with time zone,
	"created_by" uuid NOT NULL,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "webhook_endpoints_tenant_id_unique" UNIQUE("org_id","environment","id"),
	CONSTRAINT "webhook_endpoints_url_check" CHECK (char_length("webhook_endpoints"."url") <= 2048
        AND ("webhook_endpoints"."url" ~ '^https://[^[:space:]]+$' OR ("webhook_endpoints"."environment" = 'testnet' AND "webhook_endpoints"."url" ~ '^http://[^[:space:]]+$'))),
	CONSTRAINT "webhook_endpoints_previous_secret_check" CHECK (("webhook_endpoints"."previous_secret_ciphertext" IS NULL) = ("webhook_endpoints"."previous_secret_expires_at" IS NULL))
);
--> statement-breakpoint
-- Added by hand (V33): ADD FOREIGN KEY checks rows as the owner, which FORCE ROW LEVEL SECURITY
-- would refuse. FORCE comes back at the end of this migration, in the same transaction.
ALTER TABLE "destination_assets" NO FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "organizations" NO FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "api_keys" ADD CONSTRAINT "api_keys_org_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "audit_logs" ADD CONSTRAINT "audit_logs_org_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "exception_events" ADD CONSTRAINT "exception_events_exception_fk" FOREIGN KEY ("org_id","environment","exception_id") REFERENCES "public"."exceptions"("org_id","environment","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "exceptions" ADD CONSTRAINT "exceptions_org_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "idempotency_keys" ADD CONSTRAINT "idempotency_keys_org_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "outbox_events" ADD CONSTRAINT "outbox_events_org_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "reconciliation_items" ADD CONSTRAINT "reconciliation_items_run_fk" FOREIGN KEY ("org_id","environment","run_id") REFERENCES "public"."reconciliation_runs"("org_id","environment","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "reconciliation_items" ADD CONSTRAINT "reconciliation_items_allowed_asset_fk" FOREIGN KEY ("destination_id","asset_id") REFERENCES "public"."destination_assets"("destination_id","asset_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "reconciliation_runs" ADD CONSTRAINT "reconciliation_runs_org_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "webhook_attempts" ADD CONSTRAINT "webhook_attempts_delivery_fk" FOREIGN KEY ("org_id","environment","delivery_id") REFERENCES "public"."webhook_deliveries"("org_id","environment","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "webhook_deliveries" ADD CONSTRAINT "webhook_deliveries_event_fk" FOREIGN KEY ("org_id","environment","event_id") REFERENCES "public"."outbox_events"("org_id","environment","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "webhook_deliveries" ADD CONSTRAINT "webhook_deliveries_endpoint_fk" FOREIGN KEY ("org_id","environment","endpoint_id") REFERENCES "public"."webhook_endpoints"("org_id","environment","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "webhook_endpoints" ADD CONSTRAINT "webhook_endpoints_org_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "audit_logs_org_idx" ON "audit_logs" USING btree ("org_id","id");--> statement-breakpoint
CREATE INDEX "exception_events_exception_idx" ON "exception_events" USING btree ("exception_id","id");--> statement-breakpoint
CREATE UNIQUE INDEX "exceptions_dedupe_unique" ON "exceptions" USING btree ("org_id","environment","dedupe_key") WHERE "exceptions"."status" IN ('open', 'investigating');--> statement-breakpoint
CREATE INDEX "exceptions_open_idx" ON "exceptions" USING btree ("org_id","environment","id") WHERE "exceptions"."status" IN ('open', 'investigating');--> statement-breakpoint
CREATE INDEX "exceptions_subject_idx" ON "exceptions" USING btree ("subject_type","subject_id");--> statement-breakpoint
CREATE INDEX "idempotency_keys_expires_idx" ON "idempotency_keys" USING btree ("expires_at");--> statement-breakpoint
CREATE INDEX "reconciliation_items_tenant_idx" ON "reconciliation_items" USING btree ("org_id","environment","id");--> statement-breakpoint
CREATE INDEX "webhook_attempts_tenant_idx" ON "webhook_attempts" USING btree ("org_id","environment","id");--> statement-breakpoint
CREATE INDEX "webhook_deliveries_endpoint_idx" ON "webhook_deliveries" USING btree ("endpoint_id","id");--> statement-breakpoint
CREATE INDEX "webhook_deliveries_due_idx" ON "webhook_deliveries" USING btree ("next_attempt_at") WHERE "webhook_deliveries"."status" IN ('pending', 'failed_retrying');--> statement-breakpoint
ALTER TABLE "destination_assets" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "organizations" FORCE ROW LEVEL SECURITY;
