-- R2 moves from reconciliation_items (per destination) to reconciliation_asset_checks (per asset):
-- customer liability accounts are shared by all destinations (ledger-and-reconciliation.md §6.1).
-- Adding foreign keys to tables with FORCE ROW LEVEL SECURITY needs NO FORCE during this
-- migration (V33); it is one transaction and FORCE is restored at the end.
ALTER TABLE reconciliation_runs NO FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE destinations NO FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE reconciliation_items NO FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE TABLE "reconciliation_asset_checks" (
	"id" uuid PRIMARY KEY NOT NULL,
	"org_id" uuid NOT NULL,
	"environment" "environment" NOT NULL,
	"run_id" uuid NOT NULL,
	"asset_id" uuid NOT NULL,
	"snapshot_ledger" integer NOT NULL,
	"vault_holdings_total" numeric(39, 0) NOT NULL,
	"customer_liability_total" numeric(39, 0) NOT NULL,
	"suspense_total" numeric(39, 0) NOT NULL,
	"unclassified_outflow_total" numeric(39, 0) NOT NULL,
	"treasury_out_total" numeric(39, 0) NOT NULL,
	"adjustments_total" numeric(39, 0) NOT NULL,
	"identity_imbalance" numeric(39, 0) GENERATED ALWAYS AS (vault_holdings_total + customer_liability_total + suspense_total + unclassified_outflow_total
          + treasury_out_total + adjustments_total) STORED NOT NULL,
	"identity_ok" boolean GENERATED ALWAYS AS (vault_holdings_total + customer_liability_total + suspense_total + unclassified_outflow_total
          + treasury_out_total + adjustments_total = 0) STORED NOT NULL,
	"sanity_flags" text[] DEFAULT '{}'::text[] NOT NULL,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "reconciliation_asset_checks_scope_unique" UNIQUE("run_id","asset_id"),
	CONSTRAINT "reconciliation_asset_checks_snapshot_check" CHECK ("reconciliation_asset_checks"."snapshot_ledger" >= 1)
);
--> statement-breakpoint
ALTER TABLE "reconciliation_items" drop column "status";
--> statement-breakpoint
ALTER TABLE "reconciliation_items" DROP COLUMN "identity_ok";
--> statement-breakpoint
ALTER TABLE "reconciliation_items" DROP COLUMN "customer_liability_total";
--> statement-breakpoint
ALTER TABLE "reconciliation_items" ADD COLUMN "status" "reconciliation_item_status" GENERATED ALWAYS AS (CASE WHEN onchain_balance = ledger_vault_balance
          THEN 'matched'::public.reconciliation_item_status
          ELSE 'discrepancy'::public.reconciliation_item_status END) STORED NOT NULL;
--> statement-breakpoint
ALTER TABLE "reconciliation_asset_checks" ADD CONSTRAINT "reconciliation_asset_checks_run_fk" FOREIGN KEY ("org_id","environment","run_id") REFERENCES "public"."reconciliation_runs"("org_id","environment","id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "reconciliation_asset_checks" ADD CONSTRAINT "reconciliation_asset_checks_asset_fk" FOREIGN KEY ("asset_id") REFERENCES "public"."assets"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
CREATE INDEX "reconciliation_asset_checks_tenant_idx" ON "reconciliation_asset_checks" USING btree ("org_id","environment","id");
--> statement-breakpoint
ALTER TABLE "reconciliation_items" ADD CONSTRAINT "reconciliation_items_destination_fk" FOREIGN KEY ("org_id","environment","destination_id") REFERENCES "public"."destinations"("org_id","environment","id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE reconciliation_runs FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE destinations FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE reconciliation_items FORCE ROW LEVEL SECURITY;
