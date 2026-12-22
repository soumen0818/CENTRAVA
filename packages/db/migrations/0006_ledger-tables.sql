CREATE TYPE "public"."actor_type" AS ENUM('system', 'user', 'api_key');--> statement-breakpoint
CREATE TYPE "public"."journal_entry_type" AS ENUM('deposit_credit', 'deposit_suspense', 'outflow_detected', 'internal_transfer', 'manual_attribution', 'outflow_classification', 'outflow_classification_treasury', 'reversal');--> statement-breakpoint
CREATE TYPE "public"."ledger_account_type" AS ENUM('vault_holdings', 'customer_liability', 'suspense', 'unclassified_outflow', 'treasury_out', 'adjustments');--> statement-breakpoint
CREATE TYPE "public"."normal_balance" AS ENUM('debit', 'credit');--> statement-breakpoint
CREATE TABLE "journal_entries" (
	"id" uuid PRIMARY KEY NOT NULL,
	"org_id" uuid NOT NULL,
	"environment" "environment" NOT NULL,
	"type" "journal_entry_type" NOT NULL,
	"source_type" text NOT NULL,
	"source_id" uuid NOT NULL,
	"ledger_seq" integer NOT NULL,
	"posting_count" smallint NOT NULL,
	"actor_type" "actor_type" NOT NULL,
	"actor_id" uuid,
	"reason" text,
	"approved_by" uuid,
	"reverses_entry_id" uuid,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "journal_entries_reverses_unique" UNIQUE("reverses_entry_id"),
	CONSTRAINT "journal_entries_tenant_id_unique" UNIQUE("org_id","environment","id"),
	CONSTRAINT "journal_entries_tenant_id_ledger_unique" UNIQUE("org_id","environment","id","ledger_seq"),
	CONSTRAINT "journal_entries_ledger_seq_check" CHECK ("journal_entries"."ledger_seq" >= 1),
	CONSTRAINT "journal_entries_posting_count_check" CHECK ("journal_entries"."posting_count" >= 2),
	CONSTRAINT "journal_entries_source_check" CHECK (CASE "journal_entries"."type"
        WHEN 'deposit_credit' THEN "journal_entries"."source_type" = 'deposit'
        WHEN 'deposit_suspense' THEN "journal_entries"."source_type" = 'deposit'
        WHEN 'outflow_detected' THEN "journal_entries"."source_type" = 'outflow'
        ELSE "journal_entries"."source_type" <> ''
      END),
	CONSTRAINT "journal_entries_actor_check" CHECK (("journal_entries"."actor_type" = 'system') = ("journal_entries"."actor_id" IS NULL)),
	CONSTRAINT "journal_entries_chain_derived_check" CHECK (NOT ("journal_entries"."type" IN ('deposit_credit', 'deposit_suspense', 'outflow_detected', 'internal_transfer')) OR ("journal_entries"."actor_type" = 'system' AND "journal_entries"."approved_by" IS NULL)),
	CONSTRAINT "journal_entries_reversal_check" CHECK (("journal_entries"."type" = 'reversal') = ("journal_entries"."reverses_entry_id" IS NOT NULL)),
	CONSTRAINT "journal_entries_reason_check" CHECK ("journal_entries"."type" NOT IN ('manual_attribution', 'reversal')
        OR ("journal_entries"."reason" IS NOT NULL AND "journal_entries"."reason" ~ '[^[:space:]]'))
);
--> statement-breakpoint
CREATE TABLE "ledger_accounts" (
	"id" uuid PRIMARY KEY NOT NULL,
	"org_id" uuid NOT NULL,
	"environment" "environment" NOT NULL,
	"asset_id" uuid NOT NULL,
	"type" "ledger_account_type" NOT NULL,
	"destination_id" uuid,
	"customer_id" uuid,
	"normal_balance" "normal_balance" NOT NULL,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "ledger_accounts_scope_unique" UNIQUE NULLS NOT DISTINCT("org_id","environment","asset_id","type","destination_id","customer_id"),
	CONSTRAINT "ledger_accounts_tenant_id_asset_unique" UNIQUE("org_id","environment","id","asset_id"),
	CONSTRAINT "ledger_accounts_type_check" CHECK (CASE "ledger_accounts"."type"
        WHEN 'vault_holdings' THEN "ledger_accounts"."destination_id" IS NOT NULL AND "ledger_accounts"."customer_id" IS NULL AND "ledger_accounts"."normal_balance" = 'debit'
        WHEN 'customer_liability' THEN "ledger_accounts"."destination_id" IS NULL AND "ledger_accounts"."customer_id" IS NOT NULL AND "ledger_accounts"."normal_balance" = 'credit'
        WHEN 'suspense' THEN "ledger_accounts"."destination_id" IS NOT NULL AND "ledger_accounts"."customer_id" IS NULL AND "ledger_accounts"."normal_balance" = 'credit'
        WHEN 'unclassified_outflow' THEN "ledger_accounts"."destination_id" IS NOT NULL AND "ledger_accounts"."customer_id" IS NULL AND "ledger_accounts"."normal_balance" = 'debit'
        WHEN 'treasury_out' THEN "ledger_accounts"."destination_id" IS NULL AND "ledger_accounts"."customer_id" IS NULL AND "ledger_accounts"."normal_balance" = 'debit'
        WHEN 'adjustments' THEN "ledger_accounts"."destination_id" IS NULL AND "ledger_accounts"."customer_id" IS NULL
        ELSE false
      END)
);
--> statement-breakpoint
CREATE TABLE "ledger_postings" (
	"id" uuid PRIMARY KEY NOT NULL,
	"org_id" uuid NOT NULL,
	"environment" "environment" NOT NULL,
	"journal_entry_id" uuid NOT NULL,
	"account_id" uuid NOT NULL,
	"asset_id" uuid NOT NULL,
	"amount" numeric(39, 0) NOT NULL,
	"ledger_seq" integer NOT NULL,
	CONSTRAINT "ledger_postings_amount_check" CHECK ("ledger_postings"."amount" <> 0
        AND "ledger_postings"."amount" BETWEEN -170141183460469231731687303715884105728 AND 170141183460469231731687303715884105727)
);
--> statement-breakpoint
-- Added by hand (V33): ADD FOREIGN KEY checks rows as the owner, which FORCE ROW LEVEL SECURITY
-- would refuse. FORCE comes back at the end of this migration, in the same transaction.
ALTER TABLE "customers" NO FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "deposits" NO FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "destination_assets" NO FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "destinations" NO FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "organizations" NO FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "outflows" NO FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "journal_entries" ADD CONSTRAINT "journal_entries_org_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "journal_entries" ADD CONSTRAINT "journal_entries_reverses_fk" FOREIGN KEY ("org_id","environment","reverses_entry_id") REFERENCES "public"."journal_entries"("org_id","environment","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ledger_accounts" ADD CONSTRAINT "ledger_accounts_org_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ledger_accounts" ADD CONSTRAINT "ledger_accounts_asset_fk" FOREIGN KEY ("asset_id") REFERENCES "public"."assets"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ledger_accounts" ADD CONSTRAINT "ledger_accounts_destination_fk" FOREIGN KEY ("org_id","environment","destination_id") REFERENCES "public"."destinations"("org_id","environment","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ledger_accounts" ADD CONSTRAINT "ledger_accounts_allowed_asset_fk" FOREIGN KEY ("destination_id","asset_id") REFERENCES "public"."destination_assets"("destination_id","asset_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ledger_accounts" ADD CONSTRAINT "ledger_accounts_customer_fk" FOREIGN KEY ("org_id","environment","customer_id") REFERENCES "public"."customers"("org_id","environment","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ledger_postings" ADD CONSTRAINT "ledger_postings_entry_fk" FOREIGN KEY ("org_id","environment","journal_entry_id","ledger_seq") REFERENCES "public"."journal_entries"("org_id","environment","id","ledger_seq") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ledger_postings" ADD CONSTRAINT "ledger_postings_account_fk" FOREIGN KEY ("org_id","environment","account_id","asset_id") REFERENCES "public"."ledger_accounts"("org_id","environment","id","asset_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "journal_entries_source_unique" ON "journal_entries" USING btree ("source_type","source_id") WHERE "journal_entries"."type" IN ('deposit_credit', 'deposit_suspense', 'outflow_detected', 'internal_transfer');--> statement-breakpoint
CREATE INDEX "ledger_postings_balance_idx" ON "ledger_postings" USING btree ("account_id","ledger_seq");--> statement-breakpoint
CREATE INDEX "ledger_postings_entry_idx" ON "ledger_postings" USING btree ("journal_entry_id");--> statement-breakpoint
CREATE INDEX "ledger_postings_tenant_idx" ON "ledger_postings" USING btree ("org_id","environment","id");--> statement-breakpoint
ALTER TABLE "deposits" ADD CONSTRAINT "deposits_journal_entry_fk" FOREIGN KEY ("org_id","environment","journal_entry_id") REFERENCES "public"."journal_entries"("org_id","environment","id") ON DELETE no action ON UPDATE no action DEFERRABLE INITIALLY DEFERRED;--> statement-breakpoint
ALTER TABLE "outflows" ADD CONSTRAINT "outflows_journal_entry_fk" FOREIGN KEY ("org_id","environment","journal_entry_id") REFERENCES "public"."journal_entries"("org_id","environment","id") ON DELETE no action ON UPDATE no action DEFERRABLE INITIALLY DEFERRED;--> statement-breakpoint
ALTER TABLE "customers" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "deposits" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "destination_assets" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "destinations" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "organizations" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "outflows" FORCE ROW LEVEL SECURITY;
