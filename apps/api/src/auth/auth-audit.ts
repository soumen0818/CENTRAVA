// Audit entries for actions done through Better Auth (security-architecture.md §4): turning 2FA on
// or off, and revoking sessions. Better Auth's database hooks fire once per changed row, *after*
// its transaction has committed, with the endpoint that caused the change; the endpoint decides
// whether the change is an auditable action:
//
// - a user row updated with 2FA on by `/two-factor/verify-totp` (the first code confirms setup;
//   Better Auth only writes the flag then), or with 2FA off by `/two-factor/disable`;
// - a session row deleted by the revoke endpoints, or by a password change or reset (which sign
//   out other sessions). Signing out and the cleanup of expired sessions are not audited.

import type { AuditAction, AuditTargetType } from "@centrava/schemas";
import type { BetterAuthOptions } from "better-auth";
import type { RequestOrigin } from "../audit/audit.service.js";
import { truncateUserAgent } from "../audit/audit.service.js";

/** Where Better Auth's actions are recorded (`AuditService.recordForUser`). */
export interface AuthAuditSink {
  recordForUser(
    userId: string,
    origin: RequestOrigin,
    entry: {
      action: AuditAction;
      target?: { type: AuditTargetType; id: string } | undefined;
      metadata?: Record<string, unknown>;
    },
  ): Promise<void>;
  /** One entry in one organization (`AuditService.recordForOrganization`): joining it. */
  recordForOrganization(
    orgId: string,
    userId: string,
    origin: RequestOrigin,
    entry: {
      action: AuditAction;
      target?: { type: AuditTargetType; id: string } | undefined;
      metadata?: Record<string, unknown>;
    },
  ): Promise<void>;
}

/** Our auth route handler copies the request ID into this header (never the client's own value). */
export const REQUEST_ID_FORWARD_HEADER = "x-centrava-request-id";

const SESSION_REVOKING_PATHS: Readonly<Record<string, string>> = {
  "/revoke-session": "revoked",
  "/revoke-sessions": "revoked_all",
  "/revoke-other-sessions": "revoked_others",
  "/change-password": "password_changed",
  "/reset-password": "password_reset",
};

type DatabaseHooks = NonNullable<BetterAuthOptions["databaseHooks"]>;
type HookContext = Parameters<NonNullable<NonNullable<NonNullable<DatabaseHooks["user"]>["update"]>["after"]>>[1];

function originOf(ctx: HookContext, clientIpHeader: string): RequestOrigin {
  return originFromHeaders(ctx?.headers ?? ctx?.request?.headers, clientIpHeader);
}

/** Request ID, client address and user agent, from the headers our auth controller set. */
export function originFromHeaders(headers: Headers | undefined, clientIpHeader: string): RequestOrigin {
  return {
    requestId: headers?.get(REQUEST_ID_FORWARD_HEADER) ?? null,
    ip: headers?.get(clientIpHeader) ?? null,
    userAgent: truncateUserAgent(headers?.get("user-agent")),
  };
}

export function auditDatabaseHooks(sink: AuthAuditSink, clientIpHeader: string): DatabaseHooks {
  return {
    user: {
      update: {
        async after(user, ctx) {
          const path = ctx?.path;
          const enabled = (user as { twoFactorEnabled?: boolean | null }).twoFactorEnabled;
          let action: AuditAction | undefined;
          if (path === "/two-factor/verify-totp" && enabled === true) action = "auth.two_factor.enabled";
          if (path === "/two-factor/disable" && enabled === false) action = "auth.two_factor.disabled";
          if (action === undefined) return;
          await sink.recordForUser(user.id, originOf(ctx, clientIpHeader), {
            action,
            target: { type: "user", id: user.id },
            metadata: { method: "totp" },
          });
        },
      },
    },
    session: {
      delete: {
        async after(session, ctx) {
          const reason = ctx?.path === undefined ? undefined : SESSION_REVOKING_PATHS[ctx.path];
          if (reason === undefined) return;
          await sink.recordForUser(session.userId, originOf(ctx, clientIpHeader), {
            action: "session.revoked",
            target: { type: "session", id: session.id },
            metadata: { reason },
          });
        },
      },
    },
  };
}
