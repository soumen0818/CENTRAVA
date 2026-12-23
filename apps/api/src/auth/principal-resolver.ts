// Turns a request's credentials into a `Principal` (security-architecture.md §1–2):
//
// - `Authorization: Bearer ck_…`: an API key. The key alone decides the organization and the
//   environment (`ck_test_` → testnet, `ck_live_` → mainnet) and its permissions.
// - otherwise the dashboard's session cookie (Better Auth), plus `Centrava-Environment`. The
//   organization is the session's active one; the permissions are the member's role.
//
// Every failure is an `ApiError`; nothing here trusts a value the client chose (organization,
// environment, role) without checking it against the database.
import {
  type AppDatabase,
  type AuthDatabase,
  type Environment,
  findApiKeyByPrefix,
  loadMemberRole,
  loadOrganizationSwitches,
} from "@centrava/db";
import { API_KEY_PERMISSIONS, isPermission, isRole, type Permission, ROLE_PERMISSIONS } from "@centrava/schemas";
import { Inject, Injectable, Logger } from "@nestjs/common";
import { fromNodeHeaders } from "better-auth/node";
import type { Request, Response } from "express";
import { API_ENV, type ApiEnv } from "../config/env.js";
import { APP_DATABASE } from "../database/database.module.js";
import { ApiError } from "../http/api-error.js";
import { hashApiKey, hashesMatch, parseApiKey } from "./api-keys/api-key-format.js";
import { ApiKeyUsageRecorder } from "./api-keys/api-key-usage.js";
import { ApiKeyPeppers } from "./api-keys/peppers.js";
import type { Auth } from "./better-auth.js";
import type { Principal } from "./principal.js";
import { AUTH, AUTH_DATABASE } from "./tokens.js";

export const ENVIRONMENT_HEADER = "centrava-environment";

/** RFC 9110 §11.6.1: a 401 response says how to authenticate. */
const CHALLENGE = { "WWW-Authenticate": 'Bearer realm="Centrava"' };

const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

function unauthenticated(detail: string): ApiError {
  return new ApiError("unauthenticated", detail, { headers: CHALLENGE });
}

@Injectable()
export class PrincipalResolver {
  private readonly logger = new Logger(PrincipalResolver.name);
  private readonly peppers: ApiKeyPeppers;
  private readonly dashboardOrigin: string;

  constructor(
    @Inject(API_ENV) private readonly env: ApiEnv,
    @Inject(AUTH) private readonly auth: Auth,
    @Inject(AUTH_DATABASE) private readonly authDatabase: AuthDatabase,
    @Inject(APP_DATABASE) private readonly appDatabase: AppDatabase,
    private readonly usage: ApiKeyUsageRecorder,
  ) {
    this.peppers = new ApiKeyPeppers(env);
    this.dashboardOrigin = new URL(env.APP_URL).origin;
  }

  async resolve(request: Request, response: Response): Promise<Principal> {
    // An API key wins over a cookie: a server integration never acts as a browser session.
    const authorization = request.headers.authorization;
    if (authorization !== undefined) return this.fromApiKey(authorization, request);
    return this.fromSession(request, response);
  }

  private async fromApiKey(authorization: string, request: Request): Promise<Principal> {
    const match = /^Bearer (\S+)$/.exec(authorization);
    const parsed = match?.[1] === undefined ? undefined : parseApiKey(match[1]);
    if (parsed === undefined) {
      throw unauthenticated("The Authorization header must be `Bearer ck_…` with a valid API key.");
    }
    const row = await findApiKeyByPrefix(this.authDatabase.drizzle, parsed.prefix);
    // One message for an unknown prefix and a wrong secret: no way to probe which keys exist.
    const invalid = unauthenticated("The API key is not valid.");
    if (row === undefined) {
      // Same work as for a known prefix, so response times do not tell the two apart.
      hashApiKey(parsed.key, this.peppers.current().pepper);
      throw invalid;
    }
    const pepper = this.peppers.get(row.pepperVersion);
    if (pepper === undefined) {
      this.logger.error(`API key ${row.id} uses pepper version ${row.pepperVersion}, which is not configured`);
      throw invalid;
    }
    if (!hashesMatch(hashApiKey(parsed.key, pepper), row.secretHash)) throw invalid;
    // Only now, with proof of the secret, may the caller learn the key's state.
    if (row.revokedAt !== null) {
      throw new ApiError("api_key_revoked", "This API key was revoked.", { headers: CHALLENGE });
    }
    if (row.expiresAt !== null && row.expiresAt.getTime() <= Date.now()) {
      throw new ApiError("api_key_expired", "This API key has expired.", { headers: CHALLENGE });
    }
    // The database enforces the prefix/environment pairing; check it anyway (defence in depth).
    if (row.environment !== parsed.environment) throw invalid;

    const requested = request.headers[ENVIRONMENT_HEADER];
    if (requested !== undefined && requested !== row.environment) {
      throw new ApiError(
        "invalid_request",
        `Centrava-Environment does not match this API key, which is a ${row.environment} key. Leave the header out.`,
      );
    }
    await this.assertEnvironmentEnabled(row.orgId, row.environment);
    // Ignore anything a key may not hold, even if a row somehow lists it.
    const permissions = new Set<Permission>(
      row.permissions.filter((p): p is Permission => isPermission(p) && API_KEY_PERMISSIONS.has(p)),
    );
    this.usage.record({ orgId: row.orgId, environment: row.environment }, row.id);
    return {
      orgId: row.orgId,
      environment: row.environment,
      permissions,
      actor: { type: "api_key", apiKeyId: row.id, label: parsed.prefix },
    };
  }

  private async fromSession(request: Request, response: Response): Promise<Principal> {
    const result = await this.auth.api.getSession({ headers: fromNodeHeaders(request.headers), returnHeaders: true });
    // Better Auth may extend the session (at most once a day); pass its refreshed cookie on.
    for (const cookie of result.headers.getSetCookie()) response.append("Set-Cookie", cookie);
    const current = result.response;
    if (current === null) throw unauthenticated("Send an API key (`Authorization: Bearer ck_…`) or sign in.");

    // The cookie goes with every request the browser makes, including ones a malicious page
    // triggers. Changes are accepted only from the dashboard's own origin (CSRF protection).
    if (!SAFE_METHODS.has(request.method) && request.headers.origin !== this.dashboardOrigin) {
      throw new ApiError("origin_not_allowed", "Requests that change data must come from the Centrava dashboard.");
    }

    const environment = request.headers[ENVIRONMENT_HEADER];
    if (environment !== "testnet" && environment !== "mainnet") {
      throw new ApiError(
        "invalid_request",
        "Send `Centrava-Environment: testnet` or `mainnet` with a dashboard session.",
      );
    }
    const orgId = current.session.activeOrganizationId;
    if (orgId === null || orgId === undefined) {
      throw new ApiError(
        "no_active_organization",
        "Choose an organization first (`POST /v1/auth/organization/set-active`).",
      );
    }
    if (environment === "mainnet" && !this.env.FEATURE_MAINNET) throw this.environmentDisabled(environment);

    const userId = current.user.id;
    // Row-level security limits both queries to the active organization.
    const found = await this.appDatabase.tenantTx({ orgId, environment }, async (tx) => ({
      role: await loadMemberRole(tx, orgId, userId),
      organization: await loadOrganizationSwitches(tx, orgId),
    }));
    if (found.role === undefined || found.organization === undefined) {
      throw new ApiError(
        "no_active_organization",
        "You are not a member of the active organization. Choose another one (`POST /v1/auth/organization/set-active`).",
      );
    }
    const { role } = found;
    if (!isRole(role)) throw new Error(`member role "${role}" is not a Centrava role`);
    if (found.organization.require2fa && current.user.twoFactorEnabled !== true) {
      throw new ApiError(
        "two_factor_required",
        "This organization requires two-factor authentication. Turn it on in your security settings.",
      );
    }
    if (environment === "mainnet" && !found.organization.mainnetEnabled) throw this.environmentDisabled(environment);
    return {
      orgId,
      environment,
      permissions: ROLE_PERMISSIONS[role],
      actor: {
        type: "user",
        userId,
        sessionId: current.session.id,
        role,
        label: current.user.email,
        authenticatedAt: current.session.createdAt,
        twoFactorEnabled: current.user.twoFactorEnabled === true,
      },
    };
  }

  /** Mainnet needs the platform switch (FEATURE_MAINNET) and the organization's own switch. */
  private async assertEnvironmentEnabled(orgId: string, environment: Environment): Promise<void> {
    if (environment !== "mainnet") return;
    if (!this.env.FEATURE_MAINNET) throw this.environmentDisabled(environment);
    const organization = await this.appDatabase.tenantTx({ orgId, environment }, (tx) =>
      loadOrganizationSwitches(tx, orgId),
    );
    if (organization?.mainnetEnabled !== true) throw this.environmentDisabled(environment);
  }

  private environmentDisabled(environment: Environment): ApiError {
    return new ApiError("environment_disabled", `The ${environment} environment is not enabled for this organization.`);
  }
}
