import { parsePublicId } from "@centrava/core";
import { createApiKey, listApiKeys, type RouteInput, type RouteOutput, revokeApiKey } from "@centrava/schemas";
import { Controller, Req } from "@nestjs/common";
import type { Request } from "express";
import { CurrentPrincipal, type Principal } from "../auth/principal.js";
import { Input, Route } from "../http/route.js";
import { ApiKeysService, type RequestOrigin } from "./api-keys.service.js";

/** Request ID, client address and user agent, for audit entries. */
function originOf(request: Request): RequestOrigin {
  const userAgent = request.headers["user-agent"];
  return {
    requestId: typeof request.id === "string" ? request.id : null,
    ip: request.ip ?? null,
    userAgent: userAgent === undefined ? null : userAgent.slice(0, 1024),
  };
}

@Controller()
export class ApiKeysController {
  constructor(private readonly keys: ApiKeysService) {}

  @Route(createApiKey)
  create(
    @CurrentPrincipal() principal: Principal,
    @Input() input: RouteInput<typeof createApiKey>,
    @Req() request: Request,
  ): Promise<RouteOutput<typeof createApiKey>> {
    return this.keys.create(principal, input.body, originOf(request));
  }

  @Route(listApiKeys)
  list(
    @CurrentPrincipal() principal: Principal,
    @Input() input: RouteInput<typeof listApiKeys>,
  ): Promise<RouteOutput<typeof listApiKeys>> {
    return this.keys.list(principal, input.query);
  }

  @Route(revokeApiKey)
  revoke(
    @CurrentPrincipal() principal: Principal,
    @Input() input: RouteInput<typeof revokeApiKey>,
    @Req() request: Request,
  ): Promise<RouteOutput<typeof revokeApiKey>> {
    return this.keys.revoke(principal, parsePublicId("key", input.params.id), originOf(request));
  }
}
