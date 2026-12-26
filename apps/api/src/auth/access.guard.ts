// The global guard: deny by default (security-architecture.md §2.1). A handler is reachable only if
// it declares its access: a contract permission (checked against the caller's principal) or a
// public reason. The route-table meta-test fails the build for an undeclared handler; this guard
// is the runtime backstop.
import { type CanActivate, type ExecutionContext, Injectable, Logger } from "@nestjs/common";
import type { Response } from "express";
import { ApiError } from "../http/api-error.js";
import { RateLimiter } from "../http/rate-limit/rate-limiter.js";
import { accessOf, isRateLimited } from "./access.js";
import { PRINCIPAL, type RequestWithPrincipal } from "./principal.js";
import { PrincipalResolver } from "./principal-resolver.js";

/** Failures that cost the client address a token (a wrong, revoked or expired credential). */
const FAILED_AUTHENTICATION = new Set(["unauthenticated", "api_key_revoked", "api_key_expired"]);

@Injectable()
export class AccessGuard implements CanActivate {
  private readonly logger = new Logger(AccessGuard.name);

  constructor(
    private readonly resolver: PrincipalResolver,
    private readonly limits: RateLimiter,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const access = accessOf(context.getHandler());
    if (access === undefined) {
      this.logger.error(`${context.getClass().name}.${context.getHandler().name} declares no access: denied`);
      throw new ApiError("permission_denied", "This endpoint is not available.");
    }
    const http = context.switchToHttp();
    const request = http.getRequest<RequestWithPrincipal>();
    const response = http.getResponse<Response>();
    if (access.kind === "public") {
      if (isRateLimited(context.getHandler())) {
        this.limits.address(request.ip, response);
      }
      return true;
    }

    // An address that keeps failing to authenticate is refused before its credentials are checked.
    this.limits.checkFailures(request.ip, response);
    let principal: Awaited<ReturnType<PrincipalResolver["resolve"]>>;
    try {
      principal = await this.resolver.resolve(request, response);
    } catch (error) {
      if (error instanceof ApiError && FAILED_AUTHENTICATION.has(error.code)) {
        this.limits.chargeFailure(request.ip, response);
      }
      throw error;
    }
    request[PRINCIPAL] = principal; // also for the log line of a request refused below
    this.limits.principal(principal, response);
    if (!principal.permissions.has(access.permission)) {
      throw new ApiError(
        "permission_denied",
        `This needs the \`${access.permission}\` permission, which you do not have.`,
      );
    }
    return true;
  }
}
