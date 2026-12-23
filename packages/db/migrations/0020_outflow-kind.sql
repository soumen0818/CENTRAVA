-- Outflow kind (P5-T10): how tokens left a destination. The processor always knew it (it is in the
-- `outflow.detected` event), but did not store it, so the API could not show it. Existing rows are
-- filled from their stored chain event: a transfer names a receiver; otherwise the event's first
-- topic is the symbol `clawback` or `burn` (base64 XDR of the SCVal, checked against
-- @stellar/stellar-sdk 17.5.0 in the migration test). Anything else stops the migration instead
-- of guessing.
CREATE TYPE "public"."outflow_kind" AS ENUM('transfer', 'burn', 'clawback');--> statement-breakpoint
ALTER TABLE "outflows" ADD COLUMN "kind" "outflow_kind";--> statement-breakpoint
-- The owner is subject to row-level security on this table (FORCE), which would hide every row.
ALTER TABLE "outflows" NO FORCE ROW LEVEL SECURITY;--> statement-breakpoint
UPDATE "outflows" o
   SET "kind" = CASE
     WHEN o."to_address" IS NOT NULL THEN 'transfer'::"outflow_kind"
     WHEN e."topics_xdr"[1] = 'AAAADwAAAAhjbGF3YmFjaw==' THEN 'clawback'::"outflow_kind"
     WHEN e."topics_xdr"[1] = 'AAAADwAAAARidXJu' THEN 'burn'::"outflow_kind"
   END
  FROM "chain_events" e
 WHERE e."id" = o."chain_event_id";--> statement-breakpoint
ALTER TABLE "outflows" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
-- Fails if any row could not be classified.
ALTER TABLE "outflows" ALTER COLUMN "kind" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "outflows" ADD CONSTRAINT "outflows_kind_check" CHECK (("outflows"."kind" = 'transfer') = ("outflows"."to_address" IS NOT NULL));
