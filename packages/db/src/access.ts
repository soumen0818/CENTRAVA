// Queries behind the API's principal resolution (P5-T03): verifying an API key before any tenant
// is known (as centrava_auth, migration 0017), and a member's role and the organization's switches
// (as centrava_app, inside the tenant transaction, so RLS limits them to that organization).
import { and, eq } from "drizzle-orm";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import { members } from "./schema/auth.js";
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
