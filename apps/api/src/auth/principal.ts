// The authenticated caller of a request: which organization and environment it acts in, what it may
// do, and who it is (for the audit log). Resolved once per request by `AccessGuard`.
import type { Environment, TenantPrincipal } from "@centrava/db";
import type { Permission, Role } from "@centrava/schemas";
import { createParamDecorator, type ExecutionContext } from "@nestjs/common";
import type { Request } from "express";

export interface UserActor {
  readonly type: "user";
  /** users.id (UUID). */
  readonly userId: string;
  /** sessions.id (UUID). */
  readonly sessionId: string;
  readonly role: Role;
  /** The member's email address, kept in audit entries. */
  readonly label: string;
  /** When this session was created: a sign-in, with 2FA if enabled (fresh-authentication rule). */
  readonly authenticatedAt: Date;
  /** Whether the person has 2FA turned on (they cannot require it for others otherwise). */
  readonly twoFactorEnabled: boolean;
}

export interface ApiKeyActor {
  readonly type: "api_key";
  /** api_keys.id (UUID). */
  readonly apiKeyId: string;
  /** The key's prefix (`ck_test_…`), kept in audit entries. */
  readonly label: string;
}

export interface Principal extends TenantPrincipal {
  readonly environment: Environment;
  readonly permissions: ReadonlySet<Permission>;
  readonly actor: UserActor | ApiKeyActor;
}

export const PRINCIPAL = Symbol("centrava:principal");

export type RequestWithPrincipal = Request & { [PRINCIPAL]?: Principal };

/** The caller of a protected route. Use it to scope every query (`tenantTx(principal, …)`). */
export const CurrentPrincipal = createParamDecorator((_data: unknown, context: ExecutionContext): Principal => {
  const principal = context.switchToHttp().getRequest<RequestWithPrincipal>()[PRINCIPAL];
  if (principal === undefined) {
    throw new Error("@CurrentPrincipal() used on a route without a permission (public routes have no principal)");
  }
  return principal;
});
