// Members, invitations and organization settings (P5-T12, security-architecture.md §2). Each change
// runs in one tenant transaction with its audit entry. The rules:
//
// - only signed-in members manage members (`members:write` cannot be given to a key), and inviting,
//   changing a role and removing someone need a sign-in from the last 10 minutes;
// - only owners grant, change or remove the owner role (admins cannot make themselves owner);
// - the organization keeps at least one owner: checked here under the member-list lock for a clear
//   error, and enforced again by a database trigger (migration 0024) for every path;
// - one pending invitation per address, at most 50 open ones and 50 a day, never to an existing member.
import { newUuid, parsePublicId, toPublicId, type Uuid } from "@centrava/core";
import {
  type AppDatabase,
  cancelExpiredInvitations,
  cancelInvitation,
  countInvitationsSince,
  countOpenInvitations,
  countOwners,
  deleteMember,
  findInvitation,
  findMember,
  findMemberByEmail,
  type InvitationRecord,
  insertInvitation,
  isLastOwnerViolation,
  listInvitations,
  listMembers,
  loadOrganization,
  lockOrganizationMembers,
  type MemberRecord,
  type OrganizationRecord,
  setMemberRole,
  updateOrganizationSettings,
} from "@centrava/db";
import {
  type createInvitation,
  DEFAULT_PAGE_SIZE,
  type getOrganization,
  INVITATION_TTL_DAYS,
  type listInvitations as listInvitationsRoute,
  type listMembers as listMembersRoute,
  MAX_INVITATIONS_PER_DAY,
  MAX_OPEN_INVITATIONS,
  type Role,
  type RouteInput,
  type RouteOutput,
  type updateOrganization,
} from "@centrava/schemas";
import { Inject, Injectable } from "@nestjs/common";
import { AuditService, type RequestOrigin } from "../audit/audit.service.js";
import { EmailOutbox } from "../auth/email/email-outbox.js";
import { invitationEmail } from "../auth/email/templates.js";
import { requireFreshSignIn, signedInMember } from "../auth/fresh-authentication.js";
import type { Principal, UserActor } from "../auth/principal.js";
import { API_ENV, type ApiEnv } from "../config/env.js";
import { APP_DATABASE } from "../database/database.module.js";
import { ApiError } from "../http/api-error.js";

type MemberResponse = RouteOutput<typeof listMembersRoute>["data"][number];
type InvitationResponse = RouteOutput<typeof listInvitationsRoute>["data"][number];
type OrganizationResponse = RouteOutput<typeof getOrganization>;

const DAY_MS = 24 * 60 * 60 * 1000;

export function toMemberResponse(member: MemberRecord): MemberResponse {
  return {
    id: toPublicId("mem", member.id as Uuid),
    object: "member",
    user: toPublicId("usr", member.userId as Uuid),
    email: member.email,
    name: member.name,
    role: member.role as Role,
    two_factor_enabled: member.twoFactorEnabled,
    created_at: member.createdAt.toISOString(),
  };
}

export function toInvitationResponse(invitation: InvitationRecord, now = new Date()): InvitationResponse {
  const expired = invitation.status === "pending" && invitation.expiresAt <= now;
  return {
    id: toPublicId("inv", invitation.id as Uuid),
    object: "invitation",
    email: invitation.email,
    role: invitation.role as Role,
    status: expired ? "expired" : invitation.status,
    invited_by: toPublicId("usr", invitation.inviterId as Uuid),
    expires_at: invitation.expiresAt.toISOString(),
    created_at: invitation.createdAt.toISOString(),
  };
}

export function toOrganizationResponse(organization: OrganizationRecord, principal: Principal): OrganizationResponse {
  return {
    id: toPublicId("org", organization.id as Uuid),
    object: "organization",
    name: organization.name,
    slug: organization.slug,
    environment: principal.environment,
    mainnet_enabled: organization.mainnetEnabled,
    require_two_factor: organization.require2fa,
    created_at: organization.createdAt.toISOString(),
  };
}

const memberNotFound = () => new ApiError("resource_not_found", "No member with this ID.");
const invitationNotFound = () => new ApiError("resource_not_found", "No invitation with this ID.");

const lastOwner = () =>
  new ApiError("last_owner", "The organization must keep at least one owner. Make someone else an owner first.");

/** Only owners grant, change or remove the owner role. */
function assertMayTouchOwnerRole(actor: UserActor): void {
  if (actor.role !== "owner") {
    throw new ApiError("permission_denied", "Only owners can grant, change or remove the owner role.");
  }
}

/** Runs `fn`; a last-owner refusal from the database trigger becomes the API's `last_owner`. */
async function keepingAnOwner<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (error) {
    if (isLastOwnerViolation(error)) throw lastOwner();
    throw error;
  }
}

@Injectable()
export class MembersService {
  constructor(
    @Inject(APP_DATABASE) private readonly database: AppDatabase,
    @Inject(API_ENV) private readonly env: ApiEnv,
    private readonly email: EmailOutbox,
    private readonly audit: AuditService,
  ) {}

  async listMembers(
    principal: Principal,
    query: RouteInput<typeof listMembersRoute>["query"],
  ): Promise<RouteOutput<typeof listMembersRoute>> {
    const page = await this.database.tenantTx(principal, (tx) =>
      listMembers(tx, {
        limit: query.limit ?? DEFAULT_PAGE_SIZE,
        startingAfter: query.starting_after === undefined ? undefined : parsePublicId("mem", query.starting_after),
        roles: query.role,
      }),
    );
    const data = page.members.map(toMemberResponse);
    return {
      object: "list",
      data,
      has_more: page.hasMore,
      next_cursor: page.hasMore ? (data.at(-1)?.id ?? null) : null,
    };
  }

  async getMember(principal: Principal, id: string): Promise<MemberResponse> {
    const member = await this.database.tenantTx(principal, (tx) => findMember(tx, id));
    if (member === undefined) throw memberNotFound();
    return toMemberResponse(member);
  }

  async changeRole(principal: Principal, id: string, role: Role, origin: RequestOrigin): Promise<MemberResponse> {
    const actor = signedInMember(principal, "Members are managed");
    requireFreshSignIn(actor, "change a member's role");
    return keepingAnOwner(() =>
      this.database.tenantTx(principal, async (tx) => {
        await lockOrganizationMembers(tx, principal.orgId);
        const member = await findMember(tx, id);
        if (member === undefined) throw memberNotFound();
        if (member.role === role) return toMemberResponse(member);
        if (member.role === "owner" || role === "owner") assertMayTouchOwnerRole(actor);
        if (member.role === "owner" && (await countOwners(tx)) <= 1) throw lastOwner();
        await setMemberRole(tx, id, role);
        await this.audit.record(tx, principal, origin, {
          action: "member.role_changed",
          target: { type: "member", id },
          metadata: { user: toPublicId("usr", member.userId as Uuid), from: member.role, to: role },
          organizationWide: true,
        });
        return toMemberResponse({ ...member, role });
      }),
    );
  }

  async remove(principal: Principal, id: string, origin: RequestOrigin): Promise<MemberResponse> {
    const actor = signedInMember(principal, "Members are managed");
    requireFreshSignIn(actor, "remove a member");
    return keepingAnOwner(() =>
      this.database.tenantTx(principal, async (tx) => {
        await lockOrganizationMembers(tx, principal.orgId);
        const member = await findMember(tx, id);
        if (member === undefined) throw memberNotFound();
        if (member.role === "owner") {
          assertMayTouchOwnerRole(actor);
          if ((await countOwners(tx)) <= 1) throw lastOwner();
        }
        await deleteMember(tx, id);
        await this.audit.record(tx, principal, origin, {
          action: "member.removed",
          target: { type: "member", id },
          metadata: {
            user: toPublicId("usr", member.userId as Uuid),
            role: member.role,
            self: member.userId === actor.userId,
          },
          organizationWide: true,
        });
        return toMemberResponse(member);
      }),
    );
  }

  async invite(
    principal: Principal,
    body: RouteInput<typeof createInvitation>["body"],
    origin: RequestOrigin,
  ): Promise<InvitationResponse> {
    const actor = signedInMember(principal, "Members are invited");
    requireFreshSignIn(actor, "invite someone");
    if (body.role === "owner") assertMayTouchOwnerRole(actor);
    const now = new Date();

    const { invitation, organization } = await this.database.tenantTx(principal, async (tx) => {
      // Under the member-list lock, so an address cannot become a member and be invited at once.
      await lockOrganizationMembers(tx, principal.orgId);
      if ((await findMemberByEmail(tx, body.email)) !== undefined) {
        throw new ApiError("member_exists", "This person is already a member. Change their role instead.");
      }
      await cancelExpiredInvitations(tx, body.email, now);
      if ((await countOpenInvitations(tx, now)) >= MAX_OPEN_INVITATIONS) {
        throw new ApiError(
          "invitation_limit_reached",
          `The organization has ${MAX_OPEN_INVITATIONS} open invitations. Cancel some before inviting more.`,
        );
      }
      if ((await countInvitationsSince(tx, new Date(now.getTime() - DAY_MS))) >= MAX_INVITATIONS_PER_DAY) {
        throw new ApiError(
          "invitation_limit_reached",
          `The organization sent ${MAX_INVITATIONS_PER_DAY} invitations in the last 24 hours. Try again later.`,
        );
      }
      const created = await insertInvitation(tx, {
        id: newUuid(),
        orgId: principal.orgId,
        email: body.email,
        role: body.role,
        expiresAt: new Date(now.getTime() + INVITATION_TTL_DAYS * DAY_MS),
        inviterId: actor.userId,
      });
      if (created === undefined) {
        throw new ApiError(
          "invitation_pending",
          "This address already has a pending invitation. Cancel it to send a new one.",
        );
      }
      await this.audit.record(tx, principal, origin, {
        action: "member.invited",
        target: { type: "invitation", id: created.id },
        metadata: { role: body.role },
        organizationWide: true,
      });
      const org = await loadOrganization(tx);
      if (org === undefined) throw new Error("the principal's organization row is not visible");
      return { invitation: created, organization: org };
    });

    // Only once the invitation is stored: a link to one that was rolled back would lead nowhere.
    await this.database.afterCommit(async () => this.sendInvitation(invitation, organization.name, actor.label));
    return toInvitationResponse(invitation, now);
  }

  async listInvitations(
    principal: Principal,
    query: RouteInput<typeof listInvitationsRoute>["query"],
  ): Promise<RouteOutput<typeof listInvitationsRoute>> {
    const now = new Date();
    const page = await this.database.tenantTx(principal, (tx) =>
      listInvitations(tx, {
        limit: query.limit ?? DEFAULT_PAGE_SIZE,
        startingAfter: query.starting_after === undefined ? undefined : parsePublicId("inv", query.starting_after),
        statuses: query.status,
        now,
      }),
    );
    const data = page.invitations.map((invitation) => toInvitationResponse(invitation, now));
    return {
      object: "list",
      data,
      has_more: page.hasMore,
      next_cursor: page.hasMore ? (data.at(-1)?.id ?? null) : null,
    };
  }

  async cancelInvitation(principal: Principal, id: string, origin: RequestOrigin): Promise<InvitationResponse> {
    signedInMember(principal, "Invitations are managed");
    return this.database.tenantTx(principal, async (tx) => {
      const invitation = await findInvitation(tx, id, { lock: true });
      if (invitation === undefined) throw invitationNotFound();
      if (invitation.status === "canceled") return toInvitationResponse(invitation);
      if (invitation.status !== "pending") {
        throw new ApiError(
          "invitation_not_pending",
          `This invitation was ${invitation.status === "accepted" ? "accepted" : "declined"}. Remove the member instead.`,
        );
      }
      const canceled = await cancelInvitation(tx, id);
      if (canceled === undefined) throw new Error(`invitation ${id} changed while locked`);
      await this.audit.record(tx, principal, origin, {
        action: "member.invitation_canceled",
        target: { type: "invitation", id },
        metadata: { role: invitation.role },
        organizationWide: true,
      });
      return toInvitationResponse(canceled);
    });
  }

  async updateOrganization(
    principal: Principal,
    body: RouteInput<typeof updateOrganization>["body"],
    origin: RequestOrigin,
  ): Promise<OrganizationResponse> {
    const actor = signedInMember(principal, "The organization is managed");
    return this.database.tenantTx(principal, async (tx) => {
      const before = await loadOrganization(tx);
      if (before === undefined) throw new Error("the principal's organization row is not visible");
      const changes: Record<string, { from: unknown; to: unknown }> = {};
      if (body.name !== undefined && body.name !== before.name) changes["name"] = { from: before.name, to: body.name };
      const require2fa = body.require_two_factor;
      if (require2fa !== undefined && require2fa !== before.require2fa) {
        // Weakening or tightening who may sign in is a sensitive action.
        requireFreshSignIn(actor, "change the two-factor requirement");
        if (require2fa && !actor.twoFactorEnabled) {
          throw new ApiError(
            "two_factor_setup_required",
            "Turn on two-factor authentication for your own account before requiring it for everyone.",
          );
        }
        changes["require_two_factor"] = { from: before.require2fa, to: require2fa };
      }
      if (Object.keys(changes).length === 0) return toOrganizationResponse(before, principal);
      await updateOrganizationSettings(tx, principal.orgId, {
        name: changes["name"] === undefined ? undefined : body.name,
        require2fa: changes["require_two_factor"] === undefined ? undefined : require2fa,
      });
      await this.audit.record(tx, principal, origin, {
        action: "org.settings_changed",
        target: { type: "organization", id: principal.orgId },
        metadata: changes,
        organizationWide: true,
      });
      const after = await loadOrganization(tx);
      if (after === undefined) throw new Error("the principal's organization row is not visible");
      return toOrganizationResponse(after, principal);
    });
  }

  /**
   * The invitation exists even if the email fails, which the outbox logs (an admin can cancel and
   * invite again). The link opens the dashboard's invitation page, which signs the person in and
   * accepts through Better Auth.
   */
  private sendInvitation(invitation: InvitationRecord, organizationName: string, inviterEmail: string): void {
    const url = new URL(`/invitations/${toPublicId("inv", invitation.id as Uuid)}`, this.env.APP_URL).toString();
    this.email.send(
      "invitation",
      invitationEmail(invitation.email, {
        organizationName,
        inviterEmail,
        role: invitation.role,
        url,
        expiresInDays: INVITATION_TTL_DAYS,
      }),
    );
  }
}
