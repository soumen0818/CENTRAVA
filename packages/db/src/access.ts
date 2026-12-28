// Queries behind the API's principal resolution (P5-T03): verifying an API key before any tenant
// is known (as centrava_auth, migration 0017), and a member's role and the organization's switches
// (as centrava_app, inside the tenant transaction, so RLS limits them to that organization).
import { and, eq } from "drizzle-orm";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import { members, users } from "./schema/auth.js";
import { apiKeys } from "./schema/developer.js";
import type * as schema from "./schema/index.js";
import { organizations } from "./schema/organizations.js";
import type { Environment, Tx } from "./tenant.js";

/** What verifying an API key needs; never the key's name or creator. */
export interface ApiKeyForVerification {
  id: string;
  orgId: string;
  environment: Environment;
  secretHash: Uint8Array;
  pepperVersion: number;
  permissions: string[];
  expiresAt: Date | null;
  revokedAt: Date | null;
}

/** Selects only the columns centrava_auth may read (migration 0017). */
export async function findApiKeyByPrefix(
  db: NodePgDatabase<typeof schema>,
  prefix: string,
): Promise<ApiKeyForVerification | undefined> {
  const [row] = await db
    .select({
      id: apiKeys.id,
      orgId: apiKeys.orgId,
      environment: apiKeys.environment,
      secretHash: apiKeys.secretHash,
      pepperVersion: apiKeys.pepperVersion,
      permissions: apiKeys.permissions,
      expiresAt: apiKeys.expiresAt,
      revokedAt: apiKeys.revokedAt,
    })
    .from(apiKeys)
    .where(eq(apiKeys.prefix, prefix))
    .limit(1);
  return row;
}

export interface OrganizationSwitches {
  mainnetEnabled: boolean;
  require2fa: boolean;
}

/** The current tenant's organization settings that decide access. */
export async function loadOrganizationSwitches(tx: Tx, orgId: string): Promise<OrganizationSwitches | undefined> {
  const [row] = await tx
    .select({ mainnetEnabled: organizations.mainnetEnabled, require2fa: organizations.require2fa })
    .from(organizations)
    .where(eq(organizations.id, orgId))
    .limit(1);
  return row;
}

/** The user's role in the current tenant's organization, or undefined if not a member. */
export async function loadMemberRole(tx: Tx, orgId: string, userId: string): Promise<string | undefined> {
  const [row] = await tx
    .select({ role: members.role })
    .from(members)
    .where(and(eq(members.organizationId, orgId), eq(members.userId, userId)))
    .limit(1);
  return row?.role;
}

/**
 * A user's role in an organization, read as centrava_auth (no tenant context): Better Auth's
 * invitation hook checks that the inviter may still grant the invited role (P5-T12).
 */
export async function loadMemberRoleAsAuth(
  db: NodePgDatabase<typeof schema>,
  orgId: string,
  userId: string,
): Promise<string | undefined> {
  const [row] = await db
    .select({ role: members.role })
    .from(members)
    .where(and(eq(members.organizationId, orgId), eq(members.userId, userId)))
    .limit(1);
  return row?.role;
}

/** How many organizations the person owns (as centrava_auth: the API role sees one tenant only). */
export async function countOwnedOrganizations(db: NodePgDatabase<typeof schema>, userId: string): Promise<number> {
  return db.$count(members, and(eq(members.userId, userId), eq(members.role, "owner")));
}

export interface UserForAudit {
  email: string;
  /** The organizations the user belongs to. */
  orgIds: string[];
}

/**
 * Who a user is and which organizations they belong to, read as centrava_auth (before any tenant
 * is chosen). Account-level audit entries (2FA, sessions) go into each of those organizations.
 */
export async function loadUserForAudit(
  db: NodePgDatabase<typeof schema>,
  userId: string,
): Promise<UserForAudit | undefined> {
  const [user] = await db.select({ email: users.email }).from(users).where(eq(users.id, userId)).limit(1);
  if (user === undefined) return undefined;
  const rows = await db
    .select({ orgId: members.organizationId })
    .from(members)
    .where(eq(members.userId, userId))
    .orderBy(members.organizationId);
  return { email: user.email, orgIds: rows.map((row) => row.orgId) };
}
