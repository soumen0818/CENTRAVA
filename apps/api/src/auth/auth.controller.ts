import { All, Controller, Inject, Req, Res } from "@nestjs/common";
import { toNodeHandler } from "better-auth/node";
import type { Request, Response } from "express";
import { ApiError } from "../http/api-error.js";
import { WithoutContract } from "../http/route.js";
import { Public } from "./access.js";
import { REQUEST_ID_FORWARD_HEADER } from "./auth-audit.js";
import { isAllowedAuthEndpoint } from "./auth-endpoints.js";
import { AUTH_BASE_PATH, type Auth, CLIENT_IP_HEADER } from "./better-auth.js";
import { AUTH } from "./tokens.js";

/**
 * Serves Better Auth under /v1/auth inside Nest, so these requests get the same security headers,
 * request IDs, logging, body limit and 404 handling as the rest of the API. The responses follow
 * Better Auth's own protocol (used by its client in the dashboard), not our problem documents.
 */
@Controller()
export class AuthController {
  private readonly handler: (request: Request, response: Response) => Promise<void>;

  constructor(@Inject(AUTH) auth: Auth) {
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
    await this.handler(request, response);
  }
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
