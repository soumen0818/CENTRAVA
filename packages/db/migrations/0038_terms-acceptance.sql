-- Which version of the terms a person accepted at sign-up, and when (ADR-0023). Null for accounts from before.
-- centrava_auth may insert both but has no UPDATE on them (migration 0016 grants columns one by one), so the
-- record cannot be changed later.
ALTER TABLE "users" ADD COLUMN "terms_version" text;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "terms_accepted_at" timestamp (3) with time zone;--> statement-breakpoint
ALTER TABLE "users" ADD CONSTRAINT "users_terms_check" CHECK (("users"."terms_version" IS NULL) = ("users"."terms_accepted_at" IS NULL));
