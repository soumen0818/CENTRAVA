CREATE TYPE "public"."asset_kind" AS ENUM('sac_native', 'sac_classic', 'sep41');--> statement-breakpoint
CREATE TYPE "public"."customer_status" AS ENUM('active', 'archived');--> statement-breakpoint
CREATE TYPE "public"."deposit_address_status" AS ENUM('active', 'disabled');--> statement-breakpoint
CREATE TYPE "public"."destination_kind" AS ENUM('vault_contract', 'stellar_account');--> statement-breakpoint
CREATE TYPE "public"."destination_status" AS ENUM('active', 'allocation_paused', 'archived');--> statement-breakpoint
CREATE TYPE "public"."network" AS ENUM('stellar:local', 'stellar:testnet', 'stellar:mainnet');--> statement-breakpoint
CREATE TYPE "public"."routing_strategy" AS ENUM('stellar.muxed_contract', 'stellar.muxed_account', 'stellar.memo_id');--> statement-breakpoint
CREATE TABLE "assets" (
	"id" uuid PRIMARY KEY NOT NULL,
	"network" "network" NOT NULL,
	"network_epoch" integer DEFAULT 1 NOT NULL,
	"contract_id" text NOT NULL,
	"kind" "asset_kind" NOT NULL,
	"code" text NOT NULL,
	"issuer" text,
	"decimals" smallint NOT NULL,
	"display_symbol" text NOT NULL,
	"display_name" text NOT NULL,
	"verified" boolean DEFAULT false NOT NULL,
	CONSTRAINT "assets_network_contract_unique" UNIQUE("network","network_epoch","contract_id"),
	CONSTRAINT "assets_id_network_verified_unique" UNIQUE("id","network","network_epoch","verified"),
	CONSTRAINT "assets_network_epoch_check" CHECK ("assets"."network_epoch" >= 1),
	CONSTRAINT "assets_contract_id_check" CHECK ("assets"."contract_id" ~ '^C[A-Z2-7]{55}$'),
	CONSTRAINT "assets_decimals_check" CHECK ("assets"."decimals" BETWEEN 0 AND 38),
	CONSTRAINT "assets_kind_check" CHECK (CASE "assets"."kind"
        WHEN 'sac_native' THEN "assets"."code" = 'XLM' AND "assets"."issuer" IS NULL AND "assets"."decimals" = 7
        WHEN 'sac_classic' THEN "assets"."code" ~ '^[A-Za-z0-9]{1,12}$' AND "assets"."issuer" IS NOT NULL
          AND "assets"."issuer" ~ '^G[A-Z2-7]{55}$' AND "assets"."decimals" = 7
        WHEN 'sep41' THEN "assets"."issuer" IS NULL AND NOT "assets"."verified"
        ELSE false
      END)
);
--> statement-breakpoint
CREATE TABLE "customers" (
	"id" uuid PRIMARY KEY NOT NULL,
	"org_id" uuid NOT NULL,
	"environment" "environment" NOT NULL,
	"external_ref" text NOT NULL,
	"display_name" text,
	"metadata" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"status" "customer_status" DEFAULT 'active' NOT NULL,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "customers_external_ref_unique" UNIQUE("org_id","environment","external_ref"),
	CONSTRAINT "customers_tenant_id_unique" UNIQUE("org_id","environment","id"),
	CONSTRAINT "customers_external_ref_check" CHECK (char_length("customers"."external_ref") BETWEEN 1 AND 255),
	CONSTRAINT "customers_metadata_check" CHECK (jsonb_typeof("customers"."metadata") = 'object')
);
--> statement-breakpoint
CREATE TABLE "deposit_addresses" (
	"id" uuid PRIMARY KEY NOT NULL,
	"org_id" uuid NOT NULL,
	"environment" "environment" NOT NULL,
	"customer_id" uuid NOT NULL,
	"destination_id" uuid NOT NULL,
	"strategy" "routing_strategy" NOT NULL,
	"routing_id" bigint NOT NULL,
	"encoded_address" text NOT NULL,
	"memo_type" text,
	"memo_value" text,
	"encoding_version" smallint NOT NULL,
	"status" "deposit_address_status" DEFAULT 'active' NOT NULL,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"disabled_at" timestamp (3) with time zone,
	"disabled_by" uuid,
	CONSTRAINT "deposit_addresses_routing_unique" UNIQUE("destination_id","routing_id"),
	CONSTRAINT "deposit_addresses_tenant_id_unique" UNIQUE("org_id","environment","id"),
	CONSTRAINT "deposit_addresses_routing_id_check" CHECK ("deposit_addresses"."routing_id" BETWEEN 1 AND 9223372036854775807),
	CONSTRAINT "deposit_addresses_encoding_version_check" CHECK ("deposit_addresses"."encoding_version" >= 1),
	CONSTRAINT "deposit_addresses_strategy_check" CHECK (CASE "deposit_addresses"."strategy"
        WHEN 'stellar.muxed_contract' THEN "deposit_addresses"."encoded_address" ~ '^W[A-Z2-7]{68}$'
          AND "deposit_addresses"."memo_type" IS NULL AND "deposit_addresses"."memo_value" IS NULL
        WHEN 'stellar.muxed_account' THEN "deposit_addresses"."encoded_address" ~ '^M[A-Z2-7]{68}$'
          AND "deposit_addresses"."memo_type" IS NULL AND "deposit_addresses"."memo_value" IS NULL
        WHEN 'stellar.memo_id' THEN "deposit_addresses"."encoded_address" ~ '^G[A-Z2-7]{55}$'
          AND "deposit_addresses"."memo_type" IS NOT NULL AND "deposit_addresses"."memo_type" = 'id'
          AND "deposit_addresses"."memo_value" IS NOT NULL AND "deposit_addresses"."memo_value" = "deposit_addresses"."routing_id"::text
        ELSE false
      END),
	CONSTRAINT "deposit_addresses_disabled_check" CHECK (("deposit_addresses"."status" = 'disabled') = ("deposit_addresses"."disabled_at" IS NOT NULL))
);
--> statement-breakpoint
CREATE TABLE "destination_assets" (
	"org_id" uuid NOT NULL,
	"environment" "environment" NOT NULL,
	"destination_id" uuid NOT NULL,
	"asset_id" uuid NOT NULL,
	"network" "network" NOT NULL,
	"network_epoch" integer DEFAULT 1 NOT NULL,
	"asset_verified" boolean DEFAULT true NOT NULL,
	"enabled" boolean DEFAULT true NOT NULL,
	"added_by" uuid,
	"added_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "destination_assets_pk" PRIMARY KEY("destination_id","asset_id"),
	CONSTRAINT "destination_assets_verified_check" CHECK ("destination_assets"."asset_verified")
);
--> statement-breakpoint
CREATE TABLE "destinations" (
	"id" uuid PRIMARY KEY NOT NULL,
	"org_id" uuid NOT NULL,
	"environment" "environment" NOT NULL,
	"network" "network" NOT NULL,
	"network_epoch" integer DEFAULT 1 NOT NULL,
	"kind" "destination_kind" NOT NULL,
	"address" text NOT NULL,
	"label" text NOT NULL,
	"status" "destination_status" DEFAULT 'active' NOT NULL,
	"created_by" uuid,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "destinations_network_address_unique" UNIQUE("network","network_epoch","address"),
	CONSTRAINT "destinations_tenant_id_unique" UNIQUE("org_id","environment","id"),
	CONSTRAINT "destinations_id_network_unique" UNIQUE("id","network","network_epoch"),
	CONSTRAINT "destinations_network_epoch_check" CHECK ("destinations"."network_epoch" >= 1),
	CONSTRAINT "destinations_environment_network_check" CHECK (("destinations"."environment" = 'mainnet') = ("destinations"."network" = 'stellar:mainnet')),
	CONSTRAINT "destinations_address_check" CHECK (CASE "destinations"."kind"
        WHEN 'vault_contract' THEN "destinations"."address" ~ '^C[A-Z2-7]{55}$'
        WHEN 'stellar_account' THEN "destinations"."address" ~ '^G[A-Z2-7]{55}$'
        ELSE false
      END)
);
--> statement-breakpoint
CREATE TABLE "organizations" (
	"id" uuid PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"slug" text NOT NULL,
	"logo" text,
	"metadata" text,
	"mainnet_enabled" boolean DEFAULT false NOT NULL,
	"require_2fa" boolean DEFAULT false NOT NULL,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "organizations_slug_unique" UNIQUE("slug")
);
--> statement-breakpoint
ALTER TABLE "customers" ADD CONSTRAINT "customers_org_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "deposit_addresses" ADD CONSTRAINT "deposit_addresses_customer_fk" FOREIGN KEY ("org_id","environment","customer_id") REFERENCES "public"."customers"("org_id","environment","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "deposit_addresses" ADD CONSTRAINT "deposit_addresses_destination_fk" FOREIGN KEY ("org_id","environment","destination_id") REFERENCES "public"."destinations"("org_id","environment","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "destination_assets" ADD CONSTRAINT "destination_assets_destination_fk" FOREIGN KEY ("org_id","environment","destination_id") REFERENCES "public"."destinations"("org_id","environment","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "destination_assets" ADD CONSTRAINT "destination_assets_destination_network_fk" FOREIGN KEY ("destination_id","network","network_epoch") REFERENCES "public"."destinations"("id","network","network_epoch") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "destination_assets" ADD CONSTRAINT "destination_assets_asset_fk" FOREIGN KEY ("asset_id","network","network_epoch","asset_verified") REFERENCES "public"."assets"("id","network","network_epoch","verified") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "destinations" ADD CONSTRAINT "destinations_org_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "deposit_addresses_active_unique" ON "deposit_addresses" USING btree ("destination_id","customer_id","strategy") WHERE "deposit_addresses"."status" = 'active';--> statement-breakpoint
CREATE INDEX "deposit_addresses_customer_idx" ON "deposit_addresses" USING btree ("org_id","environment","customer_id");--> statement-breakpoint
CREATE INDEX "destination_assets_tenant_idx" ON "destination_assets" USING btree ("org_id","environment","destination_id");--> statement-breakpoint
CREATE INDEX "destination_assets_asset_idx" ON "destination_assets" USING btree ("asset_id");