-- Reconciliation jobs (P8-T02, ledger-and-reconciliation.md §6): a running run is the worker's job,
-- claimed with a lease; a run without a result says why; a discrepancy cannot be stored without the
-- exception that reports it. Foreign keys on FORCE ROW LEVEL SECURITY tables need NO FORCE during
-- the migration (V33); it is one transaction and FORCE is restored at the end.
ALTER TABLE reconciliation_asset_checks NO FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE reconciliation_items NO FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE exceptions NO FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "reconciliation_asset_checks" ADD COLUMN "exception_id" uuid;--> statement-breakpoint
ALTER TABLE "reconciliation_items" ADD COLUMN "exception_id" uuid;--> statement-breakpoint
ALTER TABLE "reconciliation_runs" ADD COLUMN "status_reason" text;--> statement-breakpoint
ALTER TABLE "reconciliation_runs" ADD COLUMN "attempts" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "reconciliation_runs" ADD COLUMN "lease_expires_at" timestamp (3) with time zone;--> statement-breakpoint
ALTER TABLE "reconciliation_asset_checks" ADD CONSTRAINT "reconciliation_asset_checks_exception_fk" FOREIGN KEY ("org_id","environment","exception_id") REFERENCES "public"."exceptions"("org_id","environment","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "reconciliation_items" ADD CONSTRAINT "reconciliation_items_exception_fk" FOREIGN KEY ("org_id","environment","exception_id") REFERENCES "public"."exceptions"("org_id","environment","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "reconciliation_runs_queue_idx" ON "reconciliation_runs" USING btree ("environment","id") WHERE "reconciliation_runs"."status" = 'running';--> statement-breakpoint
ALTER TABLE "reconciliation_asset_checks" ADD CONSTRAINT "reconciliation_asset_checks_exception_check" CHECK (("reconciliation_asset_checks"."exception_id" IS NULL) = "reconciliation_asset_checks"."identity_ok");--> statement-breakpoint
ALTER TABLE "reconciliation_items" ADD CONSTRAINT "reconciliation_items_exception_check" CHECK (("reconciliation_items"."exception_id" IS NULL) = ("reconciliation_items"."onchain_balance" = "reconciliation_items"."ledger_vault_balance"));--> statement-breakpoint
ALTER TABLE "reconciliation_runs" ADD CONSTRAINT "reconciliation_runs_status_reason_check" CHECK (("reconciliation_runs"."status" IN ('incomplete', 'failed')) = ("reconciliation_runs"."status_reason" IS NOT NULL)
        AND ("reconciliation_runs"."status_reason" IS NULL OR "reconciliation_runs"."status_reason" IN ('indexer_behind', 'indexer_halted', 'balance_unreadable', 'nothing_to_reconcile', 'internal_error')));--> statement-breakpoint
ALTER TABLE "reconciliation_runs" ADD CONSTRAINT "reconciliation_runs_lease_check" CHECK ("reconciliation_runs"."attempts" >= 0 AND ("reconciliation_runs"."lease_expires_at" IS NULL OR "reconciliation_runs"."status" = 'running'));
--> statement-breakpoint
ALTER TABLE reconciliation_asset_checks FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE reconciliation_items FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE exceptions FORCE ROW LEVEL SECURITY;
