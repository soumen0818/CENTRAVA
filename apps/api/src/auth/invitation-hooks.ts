// Better Auth hooks for accepting an invitation (P5-T12). Members and invitations are managed by our
// own API (src/members); the invitee, who is not a member yet, accepts through Better Auth's
// `/organization/accept-invitation`, which checks the address, expiry and status. On top:
//
// - before: the inviter must still be allowed to grant the role. An invitation sent by an admin who
//   was removed or demoted since, or an owner invitation from someone who is no longer an owner,
//   no longer works (cancel it and invite again).
// - after: `member.joined` in the audit log of that organization. Better Auth has committed by then,
//   so a failure is logged, not thrown (like the other Better Auth entries).

import { tryGetCurrentAuthEndpointContext } from "@better-auth/core/context";
import { toPublicId, type Uuid } from "@centrava/core";
import { type AuthDatabase, loadMemberRoleAsAuth } from "@centrava/db";
import { isRole, ROLE_PERMISSIONS } from "@centrava/schemas";
import { APIError } from "better-auth/api";
import { type AuthAuditSink, originFromHeaders } from "./auth-audit.js";

interface InvitationLike {
  id: string;
  organizationId: string;
  role: string;
  inviterId: string;
}

/** Whether a member with `inviterRole` may still grant `invitedRole`. */
export function inviterMayGrant(inviterRole: string | undefined, invitedRole: string): boolean {
  if (inviterRole === undefined || !isRole(inviterRole)) return false;
  if (!ROLE_PERMISSIONS[inviterRole].has("members:write")) return false;
  return invitedRole !== "owner" || inviterRole === "owner";
}

export function invitationHooks(database: AuthDatabase["drizzle"], audit: AuthAuditSink, clientIpHeader: string) {
  return {
    async beforeAcceptInvitation({ invitation }: { invitation: InvitationLike }) {
      const inviterRole = await loadMemberRoleAsAuth(database, invitation.organizationId, invitation.inviterId);
      if (!inviterMayGrant(inviterRole, invitation.role)) {
        throw APIError.from("FORBIDDEN", {
          code: "INVITER_CANNOT_GRANT_ROLE",
          message:
            "The person who invited you can no longer grant this role. Ask an owner or admin to invite you again.",
        });
      }
    },
    async afterAcceptInvitation({
      invitation,
      member,
    }: {
      invitation: InvitationLike;
      member: { id: string; userId: string; role: string };
    }) {
      const context = tryGetCurrentAuthEndpointContext();
      const headers = context?.headers ?? context?.request?.headers;
      await audit.recordForOrganization(
        invitation.organizationId,
        member.userId,
        originFromHeaders(headers, clientIpHeader),
        {
          action: "member.joined",
          target: { type: "member", id: member.id },
          metadata: { role: member.role, invitation: toPublicId("inv", invitation.id as Uuid) },
        },
      );
    },
  };
}
