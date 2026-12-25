-- Indexes for reads that got slower with every deposit, found by measuring a business with 50,000
-- customers and 100,000 deposits (P10-T02). Most are partial: they leave out the ordinary row
-- (a credited deposit, a delivered webhook), so the busy path writes nothing extra.
--
-- A balance is the sum of an account's postings. With the tenant first (the RLS policy becomes part
-- of the search) and the amount inside, PostgreSQL adds them up from the index alone.
DROP INDEX "ledger_postings_balance_idx";--> statement-breakpoint
CREATE INDEX "deposits_failed_idx" ON "deposits" USING btree ("org_id","environment","id") WHERE "deposits"."posting_status" = 'failed';--> statement-breakpoint
CREATE INDEX "journal_entries_source_idx" ON "journal_entries" USING btree ("source_id");--> statement-breakpoint
CREATE INDEX "journal_entries_rare_type_idx" ON "journal_entries" USING btree ("org_id","environment","id") WHERE "journal_entries"."type" <> 'deposit_credit';--> statement-breakpoint
CREATE INDEX "ledger_accounts_not_customer_idx" ON "ledger_accounts" USING btree ("org_id","environment","type","id") WHERE "ledger_accounts"."type" <> 'customer_liability';--> statement-breakpoint
CREATE INDEX "outbox_events_rare_type_idx" ON "outbox_events" USING btree ("org_id","environment","type","id") WHERE "outbox_events"."type" <> 'deposit.credited';--> statement-breakpoint
CREATE INDEX "webhook_deliveries_unsuccessful_idx" ON "webhook_deliveries" USING btree ("org_id","environment","id") WHERE "webhook_deliveries"."status" <> 'succeeded';--> statement-breakpoint
CREATE INDEX "ledger_postings_balance_idx" ON "ledger_postings" USING btree ("org_id","environment","account_id","ledger_seq") INCLUDE ("amount");
