import { parsePublicId } from "@centrava/core";
import { createApiKey, listApiKeys, type RouteInput, type RouteOutput, revokeApiKey } from "@centrava/schemas";
import { Controller, Req } from "@nestjs/common";
import type { Request } from "express";
import { originOf } from "../audit/audit.service.js";
import { Audited } from "../audit/audited.js";
import { CurrentPrincipal, type Principal } from "../auth/principal.js";
import { Input, Route } from "../http/route.js";
import { ApiKeysService } from "./api-keys.service.js";

type CreatedKey = RouteOutput<typeof createApiKey>;

@Controller()
export class ApiKeysController {
  constructor(private readonly keys: ApiKeysService) {}

  @Route(createApiKey)
  @Audited<CreatedKey>({
    action: "api_key.created",
    target: (key) => ({ type: "api_key", id: parsePublicId("key", key.id) }),
    // Never `secret`: only what identifies the key and what it may do.
    metadata: (key) => ({
      name: key.name,
      prefix: key.prefix,
      permissions: key.permissions,
      expires_at: key.expires_at,
    }),
  })
  create(
    @CurrentPrincipal() principal: Principal,
    @Input() input: RouteInput<typeof createApiKey>,
  ): Promise<CreatedKey> {
    return this.keys.create(principal, input.body);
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
