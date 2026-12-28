// Members, invitations and organization settings as the API manages them (P5-T12), inside a tenant
// transaction: row-level security keeps every read and write in the caller's organization. Names
// and emails come through `organization_members()` (migration 0024), because the API role cannot
// read the users table. Better Auth creates members when an invitee accepts; everything else about
// membership goes through these functions and their audit entries.
import { and, desc, eq, gt, gte, lt, lte, or, type SQL, sql } from "drizzle-orm";
import { invitations, members, organizations } from "./schema/index.js";
import type { Tx } from "./tenant.js";

export interface MemberRecord {
  id: string;
  userId: string;
  role: string;
  createdAt: Date;
  email: string;
  name: string;
  twoFactorEnabled: boolean;
}

type MemberRow = {
  id: string;
  user_id: string;
  role: string;
  created_at: Date | string;
  email: string;
  name: string;
  two_factor_enabled: boolean;
};

function toMember(row: MemberRow): MemberRecord {
  return {
    id: row.id,
    userId: row.user_id,
    role: row.role,
    createdAt: row.created_at instanceof Date ? row.created_at : new Date(row.created_at),
    email: row.email,
    name: row.name,
    twoFactorEnabled: row.two_factor_enabled,
  };
}

/**
 * Serialises changes to one organization's member list until the transaction ends (the same lock
 * the last-owner trigger takes). Take it before reading what a role change or removal depends on.
 */
export async function lockOrganizationMembers(tx: Tx, orgId: string): Promise<void> {
  await tx.execute(sql`SELECT public.lock_organization_members(${orgId}::uuid)`);
}

export interface MemberFilters {
  limit: number;
  startingAfter?: string | undefined;
  roles?: readonly string[] | undefined;
}

/** Members of the tenant's organization, newest first (keyset pages on the UUIDv7 ID). */
export async function listMembers(
  tx: Tx,
  filters: MemberFilters,
): Promise<{ members: MemberRecord[]; hasMore: boolean }> {
  const conditions: SQL[] = [sql`true`];
  if (filters.startingAfter !== undefined) conditions.push(sql`id < ${filters.startingAfter}::uuid`);
  if (filters.roles !== undefined && filters.roles.length > 0) {
    conditions.push(
      sql`role IN (${sql.join(
        filters.roles.map((role) => sql`${role}`),
        sql`, `,
      )})`,
    );
  }
  const result = await tx.execute<MemberRow>(
    sql`SELECT * FROM public.organization_members() WHERE ${sql.join(conditions, sql` AND `)}
        ORDER BY id DESC LIMIT ${filters.limit + 1}`,
  );
  const rows = result.rows.map(toMember);
  return { members: rows.slice(0, filters.limit), hasMore: rows.length > filters.limit };
}

/** One member of the tenant's organization, by member ID. */
export async function findMember(tx: Tx, id: string): Promise<MemberRecord | undefined> {
  const result = await tx.execute<MemberRow>(sql`SELECT * FROM public.organization_members() WHERE id = ${id}::uuid`);
  const row = result.rows[0];
  return row === undefined ? undefined : toMember(row);
}

/** The member with this email address (compared lower-case), if any. */
export async function findMemberByEmail(tx: Tx, email: string): Promise<MemberRecord | undefined> {
  const result = await tx.execute<MemberRow>(
    sql`SELECT * FROM public.organization_members() WHERE lower(email) = lower(${email})`,
  );
  const row = result.rows[0];
  return row === undefined ? undefined : toMember(row);
}

/** How many owners the tenant's organization has. */
export async function countOwners(tx: Tx): Promise<number> {
  const [row] = await tx.select({ count: sql<number>`count(*)::int` }).from(members).where(eq(members.role, "owner"));
  return row?.count ?? 0;
}

/** Changes a member's role. The last-owner trigger refuses a change that would leave no owner. */
export async function setMemberRole(tx: Tx, id: string, role: string): Promise<boolean> {
  const rows = await tx.update(members).set({ role }).where(eq(members.id, id)).returning({ id: members.id });
  return rows.length === 1;
}

/** Removes a member. The last-owner trigger refuses to remove the only owner. */
export async function deleteMember(tx: Tx, id: string): Promise<boolean> {
  const rows = await tx.delete(members).where(eq(members.id, id)).returning({ id: members.id });
  return rows.length === 1;
}

/** Whether an error is the last-owner trigger refusing a change (migration 0024). */
export function isLastOwnerViolation(error: unknown): boolean {
  for (let current: unknown = error; typeof current === "object" && current !== null; ) {
    if ((current as { constraint?: unknown }).constraint === "members_last_owner") return true;
    current = (current as { cause?: unknown }).cause;
  }
  return false;
}

export type InvitationStatus = "pending" | "accepted" | "rejected" | "canceled";

export interface InvitationRecord {
  id: string;
  email: string;
  role: string;
  status: InvitationStatus;
  expiresAt: Date;
  inviterId: string;
  createdAt: Date;
}

const INVITATION = {
  id: invitations.id,
  email: invitations.email,
  role: invitations.role,
  status: sql<InvitationStatus>`${invitations.status}`,
  expiresAt: invitations.expiresAt,
  inviterId: invitations.inviterId,
  createdAt: invitations.createdAt,
};

export interface InvitationFilters {
  limit: number;
  startingAfter?: string | undefined;
  /** As the API shows them: `pending` means not expired yet, `expired` a pending one past its time. */
  statuses?: readonly (InvitationStatus | "expired")[] | undefined;
  /** The moment `pending` and `expired` are judged against. */
  now: Date;
}

function invitationStatusCondition(status: InvitationStatus | "expired", now: Date): SQL | undefined {
  if (status === "pending") return and(eq(invitations.status, "pending"), gt(invitations.expiresAt, now));
  if (status === "expired") return and(eq(invitations.status, "pending"), lte(invitations.expiresAt, now));
  return eq(invitations.status, status);
}

/** Invitations of the tenant's organization, newest first. */
export async function listInvitations(
  tx: Tx,
  filters: InvitationFilters,
): Promise<{ invitations: InvitationRecord[]; hasMore: boolean }> {
  const rows = await tx
    .select(INVITATION)
    .from(invitations)
    .where(
      and(
        filters.startingAfter === undefined ? undefined : lt(invitations.id, filters.startingAfter),
        filters.statuses === undefined || filters.statuses.length === 0
          ? undefined
          : or(...filters.statuses.map((status) => invitationStatusCondition(status, filters.now))),
      ),
    )
    .orderBy(desc(invitations.id))
    .limit(filters.limit + 1);
  return { invitations: rows.slice(0, filters.limit), hasMore: rows.length > filters.limit };
}

/** One invitation of the tenant; `lock` holds its row until the transaction ends. */
export async function findInvitation(
  tx: Tx,
  id: string,
  options: { lock?: boolean } = {},
): Promise<InvitationRecord | undefined> {
  const query = tx.select(INVITATION).from(invitations).where(eq(invitations.id, id)).limit(1);
  const [row] = options.lock === true ? await query.for("update") : await query;
  return row;
}

/** Pending invitations that have not expired yet. */
export async function countOpenInvitations(tx: Tx, now: Date): Promise<number> {
  const [row] = await tx
    .select({ count: sql<number>`count(*)::int` })
    .from(invitations)
    .where(and(eq(invitations.status, "pending"), sql`${invitations.expiresAt} > ${now}`));
  return row?.count ?? 0;
}

/** Invitations made since then, whatever became of them. */
export async function countInvitationsSince(tx: Tx, since: Date): Promise<number> {
  const [row] = await tx
    .select({ count: sql<number>`count(*)::int` })
    .from(invitations)
    .where(gte(invitations.createdAt, since));
  return row?.count ?? 0;
}

/**
 * Cancels this address's pending invitations that have expired, so a new one can be sent (one
 * pending invitation per address). Returns how many were cancelled.
 */
export async function cancelExpiredInvitations(tx: Tx, email: string, now: Date): Promise<number> {
  const rows = await tx
    .update(invitations)
    .set({ status: "canceled" })
    .where(and(eq(invitations.email, email), eq(invitations.status, "pending"), lte(invitations.expiresAt, now)))
    .returning({ id: invitations.id });
  return rows.length;
}

export interface NewInvitation {
  id: string;
  orgId: string;
  /** Lower-case. */
  email: string;
  role: string;
  expiresAt: Date;
  inviterId: string;
}

/** Stores a pending invitation; undefined if this address already has one (unique index). */
export async function insertInvitation(tx: Tx, invitation: NewInvitation): Promise<InvitationRecord | undefined> {
  const [row] = await tx
    .insert(invitations)
    .values({
      id: invitation.id,
      organizationId: invitation.orgId,
      email: invitation.email,
      role: invitation.role,
      status: "pending",
      expiresAt: invitation.expiresAt,
      inviterId: invitation.inviterId,
    })
    .onConflictDoNothing()
    .returning(INVITATION);
  return row;
}

/** Cancels a pending invitation (expired ones included); undefined if it was not pending. */
export async function cancelInvitation(tx: Tx, id: string): Promise<InvitationRecord | undefined> {
  const [row] = await tx
    .update(invitations)
    .set({ status: "canceled" })
    .where(and(eq(invitations.id, id), eq(invitations.status, "pending")))
    .returning(INVITATION);
  return row;
}

export interface OrganizationSettings {
  name?: string | undefined;
  require2fa?: boolean | undefined;
}

/** Changes the tenant organization's own settings (the API role may change only these two). */
export async function updateOrganizationSettings(tx: Tx, orgId: string, settings: OrganizationSettings): Promise<void> {
  const changes: { name?: string; require2fa?: boolean } = {};
  if (settings.name !== undefined) changes.name = settings.name;
  if (settings.require2fa !== undefined) changes.require2fa = settings.require2fa;
  if (Object.keys(changes).length === 0) return;
  await tx.update(organizations).set(changes).where(eq(organizations.id, orgId));
}
