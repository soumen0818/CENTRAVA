import { boolean, pgTable, text } from "drizzle-orm/pg-core";
import { createdAt, primaryId } from "./columns.js";

/**
 * A tenant. Better Auth's organization plugin will manage this table (P5-T02), so `name`, `slug`,
 * `logo`, `metadata` and `created_at` follow its schema (verification log V32); `mainnet_enabled`
 * and `require_2fa` are ours.
 */
export const organizations = pgTable("organizations", {
  id: primaryId(),
  name: text("name").notNull(),
  slug: text("slug").notNull().unique("organizations_slug_unique"),
  logo: text("logo"),
  /** Better Auth stores JSON as text here; our own settings get real columns instead. */
  metadata: text("metadata"),
  mainnetEnabled: boolean("mainnet_enabled").notNull().default(false),
  require2fa: boolean("require_2fa").notNull().default(false),
  createdAt: createdAt(),
});
