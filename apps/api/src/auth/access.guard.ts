// The global guard: deny by default (security-architecture.md §2.1). A handler is reachable only if
// it declares its access: a contract permission (checked against the caller's principal) or a
// public reason. The route-table meta-test fails the build for an undeclared handler; this guard
// is the runtime backstop.
import { type CanActivate, type ExecutionContext, Injectable, Logger } from "@nestjs/common";
import type { Response } from "express";
import { ApiError } from "../http/api-error.js";
import { accessOf } from "./access.js";
import { PRINCIPAL, type RequestWithPrincipal } from "./principal.js";
import { PrincipalResolver } from "./principal-resolver.js";

@Injectable()
export class AccessGuard implements CanActivate {
  private readonly logger = new Logger(AccessGuard.name);

  constructor(private readonly resolver: PrincipalResolver) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const access = accessOf(context.getHandler());
    if (access === undefined) {
      this.logger.error(`${context.getClass().name}.${context.getHandler().name} declares no access: denied`);
      throw new ApiError("permission_denied", "This endpoint is not available.");
    }
    if (access.kind === "public") return true;

    const http = context.switchToHttp();
    const request = http.getRequest<RequestWithPrincipal>();
    const principal = await this.resolver.resolve(request, http.getResponse<Response>());
    if (!principal.permissions.has(access.permission)) {
      throw new ApiError(
        "permission_denied",
        `This needs the \`${access.permission}\` permission, which you do not have.`,
      );
    }
    request[PRINCIPAL] = principal;
    return true;
  }
}
