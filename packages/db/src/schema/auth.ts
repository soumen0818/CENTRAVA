// Dashboard identity, owned by Better Auth (ADR-0009, data-model.md §4.1). The property names are
// Better Auth's field names (its Drizzle adapter maps them), the columns follow our naming. The
// field list was read from Better Auth 1.7.31 itself (`getAuthTables` with the organization and
// two-factor plugins; verification log V59). IDs are UUIDv7 made by the API (`generateId`).
//
// Only the `centrava_auth` role reads and writes these tables (migration 0016): password hashes,
// session tokens and 2FA secrets are out of reach of every other service. One exception: the worker
// deletes expired sessions and verifications, of which it sees only the ID and the end (0040).
import { sql } from "drizzle-orm";
import { boolean, check, index, integer, pgTable, text, unique, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { createdAt, primaryId, timestamptz } from "./columns.js";
import { organizations } from "./organizations.js";

const updatedAt = () => timestamptz("updated_at").notNull().defaultNow();

/** The organization roles (security-architecture.md §2.2). */
export const MEMBER_ROLES = ["owner", "admin", "developer", "operator", "viewer"] as const;
export type MemberRole = (typeof MEMBER_ROLES)[number];

const roleList = sql.raw(MEMBER_ROLES.map((role) => `'${role}'`).join(", "));

export const users = pgTable(
  "users",
  {
    id: primaryId(),
    name: text("name").notNull(),
    /** Stored lower-case by Better Auth. */
    email: text("email").notNull().unique("users_email_unique"),
    emailVerified: boolean("email_verified").notNull().default(false),
    image: text("image"),
    twoFactorEnabled: boolean("two_factor_enabled").notNull().default(false),
    /** The version of the terms accepted at sign-up, and when. Null: an account from before migration 0038. */
    termsVersion: text("terms_version"),
    termsAcceptedAt: timestamptz("terms_accepted_at"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table) => [check("users_terms_check", sql`(${table.termsVersion} IS NULL) = (${table.termsAcceptedAt} IS NULL)`)],
);

/**
 * Dashboard sessions. `expires_at` slides forward while the session is used (7 days idle) but a
 * trigger caps it at 30 days after `created_at` (security-architecture.md §1.1, migration 0016).
 */
export const sessions = pgTable(
  "sessions",
  {
    id: primaryId(),
    /** The value in the session cookie. */
    token: text("token").notNull().unique("sessions_token_unique"),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    expiresAt: timestamptz("expires_at").notNull(),
    ipAddress: text("ip_address"),
    userAgent: text("user_agent"),
    activeOrganizationId: uuid("active_organization_id").references(() => organizations.id, { onDelete: "set null" }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table) => [index("sessions_user_idx").on(table.userId)],
);

/** Sign-in methods of a user. For email and password: `provider_id = 'credential'` and the hash. */
export const accounts = pgTable(
  "accounts",
  {
    id: primaryId(),
    accountId: text("account_id").notNull(),
    providerId: text("provider_id").notNull(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    /** scrypt hash (Better Auth default). */
    password: text("password"),
    accessToken: text("access_token"),
    refreshToken: text("refresh_token"),
    idToken: text("id_token"),
    accessTokenExpiresAt: timestamptz("access_token_expires_at"),
    refreshTokenExpiresAt: timestamptz("refresh_token_expires_at"),
    scope: text("scope"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table) => [
    index("accounts_user_idx").on(table.userId),
    unique("accounts_provider_account_unique").on(table.providerId, table.accountId),
  ],
);

/** Short-lived tokens: email verification, password reset. */
export const verifications = pgTable(
  "verifications",
  {
    id: primaryId(),
    identifier: text("identifier").notNull(),
    value: text("value").notNull(),
    expiresAt: timestamptz("expires_at").notNull(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table) => [index("verifications_identifier_idx").on(table.identifier)],
);

/** TOTP 2FA. `secret` and `backup_codes` are encrypted by Better Auth with BETTER_AUTH_SECRET. */
export const twoFactors = pgTable(
  "two_factors",
  {
    id: primaryId(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    secret: text("secret").notNull(),
    backupCodes: text("backup_codes").notNull(),
    verified: boolean("verified").notNull().default(false),
    failedVerificationCount: integer("failed_verification_count").notNull().default(0),
    lockedUntil: timestamptz("locked_until"),
  },
  (table) => [unique("two_factors_user_unique").on(table.userId)],
);

/** Who belongs to which organization, with which role. */
export const members = pgTable(
  "members",
  {
    id: primaryId(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id),
    role: text("role").notNull(),
    createdAt: createdAt(),
  },
  (table) => [
    unique("members_organization_user_unique").on(table.organizationId, table.userId),
    index("members_user_idx").on(table.userId),
    check("members_role_check", sql`${table.role} in (${roleList})`),
  ],
);

export const invitations = pgTable(
  "invitations",
  {
    id: primaryId(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id),
    /** Stored lower-case by Better Auth. */
    email: text("email").notNull(),
    role: text("role").notNull(),
    status: text("status").notNull().default("pending"),
    expiresAt: timestamptz("expires_at").notNull(),
    inviterId: uuid("inviter_id")
      .notNull()
      .references(() => users.id),
    createdAt: createdAt(),
  },
  (table) => [
    index("invitations_organization_idx").on(table.organizationId),
    // One pending invitation per address and organization (P5-T12): a second invite is refused.
    uniqueIndex("invitations_pending_email_unique")
      .on(table.organizationId, table.email)
      .where(sql`${table.status} = 'pending'`),
    check("invitations_email_lower_check", sql`${table.email} = lower(${table.email})`),
    index("invitations_email_idx").on(table.email),
    check("invitations_role_check", sql`${table.role} in (${roleList})`),
    check("invitations_status_check", sql`${table.status} in ('pending', 'accepted', 'rejected', 'canceled')`),
  ],
);
