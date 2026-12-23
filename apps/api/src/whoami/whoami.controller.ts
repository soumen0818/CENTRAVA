import { toPublicId, type Uuid } from "@centrava/core";
import { getAuthContext, PERMISSIONS, type RouteOutput } from "@centrava/schemas";
import { Controller } from "@nestjs/common";
import { CurrentPrincipal, type Principal } from "../auth/principal.js";
import { Route } from "../http/route.js";

@Controller()
export class WhoamiController {
  @Route(getAuthContext)
  whoami(@CurrentPrincipal() principal: Principal): RouteOutput<typeof getAuthContext> {
    const { actor } = principal;
    return {
      object: "auth_context",
      organization: toPublicId("org", principal.orgId as Uuid),
      environment: principal.environment,
      actor:
        actor.type === "user"
          ? { type: "user", user: toPublicId("usr", actor.userId as Uuid), role: actor.role }
          : { type: "api_key", api_key: toPublicId("key", actor.apiKeyId as Uuid) },
      permissions: PERMISSIONS.filter((permission) => principal.permissions.has(permission)),
    };
  }
}
