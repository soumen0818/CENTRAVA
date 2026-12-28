// Members and invitations of the organization (P5-T12, security-architecture.md §2). Managed from
// the dashboard: `members:write` can never be given to an API key. The invitee accepts through
// Better Auth (`POST /v1/auth/organization/accept-invitation`), signed in with the invited address.
import { z } from "zod";
import { ROLES } from "../access/permissions.js";
import { listOf, paginationQuery, publicId, repeatableQuery, timestamp } from "../contract/common.js";
import { defineRoute } from "../contract/route.js";

/** How long an invitation can be accepted. */
export const INVITATION_TTL_DAYS = 7;

/** Pending, unexpired invitations an organization may have at once (no bulk invitation spam). */
export const MAX_OPEN_INVITATIONS = 50;

/** Invitations an organization may send in 24 hours, cancelled ones included: each one is an email. */
export const MAX_INVITATIONS_PER_DAY = 50;

const role = z.enum(ROLES).meta({
  description:
    "`owner`: everything, including members and owners. `admin`: members (not owners), keys, webhooks, destinations, settings. `developer`: keys, webhooks, event log, customers, deposit addresses. `operator`: deposits, exceptions, reconciliation. `viewer`: read-only operations data.",
});

export const MemberSchema = z
  .object({
    id: publicId("mem"),
    object: z.literal("member"),
    user: publicId("usr"),
    email: z.string().meta({ examples: ["dana@example.com"] }),
    name: z.string().meta({ examples: ["Dana Lee"] }),
    role,
    two_factor_enabled: z
      .boolean()
      .meta({ description: "Whether the person has turned on two-factor authentication for their account." }),
    created_at: timestamp.meta({ description: "When the person joined the organization." }),
  })
  .meta({ id: "Member", description: "A person in the organization, with their role." });

export const MemberListSchema = listOf(MemberSchema, "MemberList");

export const INVITATION_STATUSES = ["pending", "accepted", "rejected", "canceled", "expired"] as const;

export const InvitationSchema = z
  .object({
    id: publicId("inv"),
    object: z.literal("invitation"),
    email: z.string().meta({ description: "The invited address, lower-case.", examples: ["erin@example.com"] }),
    role,
    status: z.enum(INVITATION_STATUSES).meta({
      description:
        "`pending` until the person accepts or declines, it is cancelled, or `expires_at` passes (`expired`).",
    }),
    invited_by: publicId("usr"),
    expires_at: timestamp,
    created_at: timestamp,
  })
  .meta({ id: "Invitation", description: "An invitation to join the organization." });

export const InvitationListSchema = listOf(InvitationSchema, "InvitationList");

const memberParams = z.strictObject({ id: publicId("mem") });
const invitationParams = z.strictObject({ id: publicId("inv") });

export const listMembers = defineRoute({
  operationId: "listMembers",
  method: "get",
  path: "/v1/members",
  tag: "Members",
  summary: "List members",
  description: "Everyone in the organization, newest first. Members belong to the organization, not to an environment.",
  access: { permission: "members:read" },
  request: {
    query: z.strictObject({
      ...paginationQuery("mem"),
      role: repeatableQuery(ROLES).meta({ description: "Only these roles (repeat the parameter for several)." }),
    }),
  },
  response: { status: 200, description: "A page of members.", schema: MemberListSchema },
});

export const getMember = defineRoute({
  operationId: "getMember",
  method: "get",
  path: "/v1/members/{id}",
  tag: "Members",
  summary: "Get a member",
  access: { permission: "members:read" },
  request: { params: memberParams },
  response: { status: 200, description: "The member.", schema: MemberSchema },
  errors: ["resource_not_found"],
});

export const updateMember = defineRoute({
  operationId: "updateMember",
  method: "patch",
  path: "/v1/members/{id}",
  tag: "Members",
  summary: "Change a member's role",
  description:
    "Dashboard session only, signed in within the last 10 minutes. Only owners can make someone an owner or change an owner's role, and the organization always keeps at least one owner. The change applies to the member's next request. Audited.",
  access: { permission: "members:write" },
  request: { params: memberParams, body: z.strictObject({ role }) },
  response: { status: 200, description: "The member with the new role.", schema: MemberSchema },
  errors: ["resource_not_found", "reauthentication_required", "last_owner"],
});

export const removeMember = defineRoute({
  operationId: "removeMember",
  method: "delete",
  path: "/v1/members/{id}",
  tag: "Members",
  summary: "Remove a member",
  description:
    "Dashboard session only, signed in within the last 10 minutes. The person loses access on their next request. Only owners can remove an owner, and the last owner cannot be removed. You can remove yourself (leave). API keys the person created belong to the organization and keep working: review them. Audited.",
  access: { permission: "members:write" },
  request: { params: memberParams },
  response: { status: 200, description: "The member as they were, now removed.", schema: MemberSchema },
  errors: ["resource_not_found", "reauthentication_required", "last_owner"],
});

export const createInvitation = defineRoute({
  operationId: "createInvitation",
  method: "post",
  path: "/v1/invitations",
  tag: "Members",
  summary: "Invite someone",
  description: `Dashboard session only, signed in within the last 10 minutes. Emails a link to the address. The person signs in (or creates an account) with that address and accepts within ${INVITATION_TTL_DAYS} days. Only owners can invite owners. One pending invitation per address, and at most ${MAX_OPEN_INVITATIONS} open invitations per organization and ${MAX_INVITATIONS_PER_DAY} sent in 24 hours. Audited.`,
  access: { permission: "members:write" },
  request: {
    body: z.strictObject({
      email: z
        .email()
        .max(254)
        .transform((value) => value.trim().toLowerCase())
        .meta({ examples: ["erin@example.com"] }),
      role,
    }),
  },
  response: { status: 201, description: "The new invitation.", schema: InvitationSchema },
  errors: ["reauthentication_required", "member_exists", "invitation_pending", "invitation_limit_reached"],
});

export const listInvitations = defineRoute({
  operationId: "listInvitations",
  method: "get",
  path: "/v1/invitations",
  tag: "Members",
  summary: "List invitations",
  description: "Invitations of the organization, newest first, whatever their status.",
  access: { permission: "members:read" },
  request: {
    query: z.strictObject({
      ...paginationQuery("inv"),
      status: repeatableQuery(INVITATION_STATUSES).meta({
        description: "Only these statuses (repeat the parameter for several).",
      }),
    }),
  },
  response: { status: 200, description: "A page of invitations.", schema: InvitationListSchema },
});

export const cancelInvitation = defineRoute({
  operationId: "cancelInvitation",
  method: "post",
  path: "/v1/invitations/{id}/cancel",
  tag: "Members",
  summary: "Cancel an invitation",
  description:
    "The link stops working. Cancelling a cancelled invitation changes nothing and returns it; an accepted or declined one cannot be cancelled (remove the member instead). Audited.",
  access: { permission: "members:write" },
  request: { params: invitationParams },
  response: { status: 200, description: "The cancelled invitation.", schema: InvitationSchema },
  errors: ["resource_not_found", "invitation_not_pending"],
});
