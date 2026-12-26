import type { IncomingMessage } from "node:http";
import { expect, it } from "vitest";
import { PRINCIPAL } from "../auth/principal.js";
import { requestContext } from "./request-context.js";

it("names the key or member behind a request, by ID only", () => {
  const request = (actor?: object) =>
    ({
      ip: "203.0.113.9",
      ...(actor === undefined ? {} : { [PRINCIPAL]: { orgId: "org", environment: "testnet", actor } }),
    }) as unknown as IncomingMessage;
  expect(requestContext(request())).toEqual({ clientIp: "203.0.113.9" });
  expect(requestContext(request({ type: "api_key", apiKeyId: "key", label: "ck_test_x" }))).toEqual({
    clientIp: "203.0.113.9",
    orgId: "org",
    environment: "testnet",
    actor: { type: "api_key", id: "key" },
  });
  expect(requestContext(request({ type: "user", userId: "u", label: "a@example.test" }))["actor"]).toEqual({
    type: "user",
    id: "u",
  });
});
