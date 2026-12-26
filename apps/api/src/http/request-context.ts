// Who made a request, for its log line: without it, the log shows only the dashboard's own address and
// cannot answer "what did this key do" after a leak (observability-and-runbooks.md).
import type { IncomingMessage } from "node:http";
import { PRINCIPAL, type RequestWithPrincipal } from "../auth/principal.js";

export function requestContext(raw: IncomingMessage): Record<string, unknown> {
  const request = raw as unknown as RequestWithPrincipal;
  const principal = request[PRINCIPAL];
  return {
    // Express works it out from the proxies we trust; a client cannot choose it.
    clientIp: request.ip,
    ...(principal === undefined
      ? {}
      : {
          orgId: principal.orgId,
          environment: principal.environment,
          actor:
            principal.actor.type === "api_key"
              ? { type: "api_key", id: principal.actor.apiKeyId }
              : { type: "user", id: principal.actor.userId },
        }),
  };
}
