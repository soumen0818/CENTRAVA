import { createHmac } from "node:crypto";
import { All, Controller, Inject, Logger, Req, Res } from "@nestjs/common";
import { toNodeHandler } from "better-auth/node";
import type { Request, Response } from "express";
import { API_ENV, type ApiEnv } from "../config/env.js";
import { ApiError } from "../http/api-error.js";
import { WithoutContract } from "../http/route.js";
import { Public } from "./access.js";
import { REQUEST_ID_FORWARD_HEADER } from "./auth-audit.js";
import { isAllowedAuthEndpoint } from "./auth-endpoints.js";
import { refusedAuthInput, uniqueConstraintOf } from "./auth-input.js";
import { AUTH_BASE_PATH, type Auth, CLIENT_IP_HEADER } from "./better-auth.js";
import { AUTH } from "./tokens.js";

/** Endpoints whose use is a security event, with its name in the log (security-architecture.md §4.1). */
const SECURITY_EVENTS: Readonly<Record<string, string>> = {
  "/sign-up/email": "auth.sign_up",
  "/sign-in/email": "auth.password_sign_in",
  "/two-factor/verify-totp": "auth.totp",
  "/two-factor/verify-backup-code": "auth.backup_code",
  "/sign-out": "auth.sign_out",
  "/request-password-reset": "auth.password_reset_requested",
  "/reset-password": "auth.password_reset",
  "/change-password": "auth.password_change",
  "/two-factor/enable": "auth.two_factor_setup",
  "/two-factor/disable": "auth.two_factor_disable",
};

/**
 * Serves Better Auth under /v1/auth inside Nest, so these requests get the same security headers,
 * request IDs, logging, body limit and 404 handling as the rest of the API. The responses follow
 * Better Auth's own protocol (used by its client in the dashboard), not our problem documents.
 */
@Controller()
export class AuthController {
  private readonly logger = new Logger("SecurityEvents");
  private readonly handler: (request: Request, response: Response) => Promise<void>;

  constructor(
    @Inject(AUTH) auth: Auth,
    @Inject(API_ENV) private readonly env: ApiEnv,
  ) {
    this.handler = toNodeHandler(auth);
  }

  @All(`${AUTH_BASE_PATH}/*path`)
  @WithoutContract("Better Auth's own protocol (ADR-0009); allow-listed in auth-endpoints.ts")
  @Public("sign-up and sign-in happen before there is a session; Better Auth checks sessions itself")
  async forward(@Req() request: Request, @Res() response: Response): Promise<void> {
    const path = request.path.slice(AUTH_BASE_PATH.length);
    if (!isAllowedAuthEndpoint(request.method, path)) {
      throw new ApiError("route_not_found", "No endpoint matches this method and path.");
    }
    // Better Auth rate-limits and records sessions by client IP, read from this header. Overwrite
    // whatever the client sent: a client-chosen value would let anyone dodge the rate limit.
    if (request.ip === undefined) delete request.headers[CLIENT_IP_HEADER];
    else request.headers[CLIENT_IP_HEADER] = request.ip;
    // Audit entries written by Better Auth's hooks carry the request ID (overwritten the same way).
    if (typeof request.id === "string") request.headers[REQUEST_ID_FORWARD_HEADER] = request.id;
    else delete request.headers[REQUEST_ID_FORWARD_HEADER];
    // A password change signs out every other session, whatever the client asked for
    // (security-architecture.md §1.1). Better Auth re-serializes the parsed body (V59).
    if (path === "/change-password" && isPlainObject(request.body)) {
      request.body = { ...request.body, revokeOtherSessions: true };
    }
    // "Trust this device" would let a stolen code skip 2FA for 30 days. The dashboard does not offer it.
    if (path.startsWith("/two-factor/verify-") && isPlainObject(request.body)) {
      const { trustDevice: _, ...body } = request.body;
      request.body = body;
    }
    this.logSecurityEvent(path, request, response);
    const refused = refusedAuthInput(request.body) ?? refusedAuthInput(request.query);
    if (refused !== undefined) {
      response.status(400).json(refused);
      return;
    }
    try {
      await this.handler(request, response);
    } catch (error) {
      const constraint = uniqueConstraintOf(error);
      if (constraint === undefined || response.headersSent) throw error;
      // Two requests at the same moment; both looked before either had stored anything.
      response
        .status(409)
        .json(
          constraint === "organizations_slug_unique"
            ? { code: "ORGANIZATION_ALREADY_EXISTS", message: "Organization already exists" }
            : { code: "CHANGED_AT_THE_SAME_TIME", message: "This was just done by another request." },
        );
    }
  }

  /**
   * One line per sign-in, code, reset and so on, once its outcome is known. The account is a keyed hash
   * of the address: enough to see many tries against one account, without addresses in the logs.
   */
  private logSecurityEvent(path: string, request: Request, response: Response): void {
    const event = SECURITY_EVENTS[path];
    if (event === undefined) return;
    const email = isPlainObject(request.body) ? request.body["email"] : undefined;
    const account =
      typeof email === "string"
        ? createHmac("sha256", this.env.BETTER_AUTH_SECRET)
            .update(`log-account:${email.trim().toLowerCase()}`)
            .digest("hex")
            .slice(0, 16)
        : undefined;
    const clientIp = request.ip;
    response.once("finish", () => {
      const outcome = response.statusCode < 400 ? "success" : "failure";
      const line = { msg: `${event} ${outcome}`, event, outcome, status: response.statusCode, account, clientIp };
      if (outcome === "success") this.logger.log(line);
      else this.logger.warn(line);
    });
  }
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
