-- Collective exceptions (P8-T04, threat model D3): which deposits a flood exception collected.
-- Foreign keys to FORCE ROW LEVEL SECURITY tables need NO FORCE during the migration (V33); it is one
-- transaction and FORCE is restored below.
ALTER TABLE deposits NO FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE exceptions NO FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE TABLE "exception_deposits" (
	"deposit_id" uuid PRIMARY KEY NOT NULL,
	"org_id" uuid NOT NULL,
	"environment" "environment" NOT NULL,
	"exception_id" uuid NOT NULL,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "exception_deposits" ADD CONSTRAINT "exception_deposits_deposit_fk" FOREIGN KEY ("org_id","environment","deposit_id") REFERENCES "public"."deposits"("org_id","environment","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "exception_deposits" ADD CONSTRAINT "exception_deposits_exception_fk" FOREIGN KEY ("org_id","environment","exception_id") REFERENCES "public"."exceptions"("org_id","environment","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "exception_deposits_exception_idx" ON "exception_deposits" USING btree ("exception_id","deposit_id");
--> statement-breakpoint
ALTER TABLE deposits FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE exceptions FORCE ROW LEVEL SECURITY;
--> statement-breakpoint

CREATE TRIGGER exception_deposits_immutable BEFORE UPDATE OR DELETE ON exception_deposits
  FOR EACH ROW EXECUTE FUNCTION public.raise_immutable();
--> statement-breakpoint
CREATE TRIGGER exception_deposits_no_truncate BEFORE TRUNCATE ON exception_deposits
  FOR EACH STATEMENT EXECUTE FUNCTION public.raise_immutable();
--> statement-breakpoint

ALTER TABLE exception_deposits ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE exception_deposits FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON exception_deposits
  USING (org_id = app_current_org_id() AND environment = app_current_environment())
  WITH CHECK (org_id = app_current_org_id() AND environment = app_current_environment());
--> statement-breakpoint

-- The processor writes the links; everyone else only reads them.
GRANT SELECT ON exception_deposits TO centrava_app, centrava_system, centrava_readonly;
--> statement-breakpoint
GRANT INSERT ON exception_deposits TO centrava_system;
