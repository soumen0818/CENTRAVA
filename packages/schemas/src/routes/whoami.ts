// Who is calling: the organization, environment and permissions the credentials resolve to. Useful
// to check a new API key, and for the dashboard to show only what a member may do.
import { z } from "zod";
import { PERMISSIONS, ROLES } from "../access/permissions.js";
import { defineRoute } from "../contract/route.js";

export const AuthContextSchema = z
  .object({
    object: z.literal("auth_context"),
    organization: z.string().meta({ description: "Organization ID.", examples: ["org_01jfzq3v8se6fa5gq2k1v0m3xd"] }),
    environment: z.enum(["testnet", "mainnet"]).meta({ description: "Environment every request is scoped to." }),
    actor: z
      .discriminatedUnion("type", [
        z.object({
          type: z.literal("user"),
          user: z.string().meta({ description: "User ID.", examples: ["usr_01jfzq3v8se6fa5gq2k1v0m3xd"] }),
          role: z.enum(ROLES),
        }),
        z.object({
          type: z.literal("api_key"),
          api_key: z.string().meta({ description: "API key ID.", examples: ["key_01jfzq3v8se6fa5gq2k1v0m3xd"] }),
        }),
      ])
      .meta({ description: "A signed-in member (dashboard session) or an API key." }),
    permissions: z
      .array(z.enum(PERMISSIONS))
      .meta({ description: "Every permission the caller holds, in the order of the permission table." }),
  })
  .meta({ id: "AuthContext", description: "What the credentials of this request resolve to." });

export const getAuthContext = defineRoute({
  operationId: "getAuthContext",
  method: "get",
  path: "/v1/whoami",
  tag: "Authentication",
  summary: "Who am I",
  description:
    "Returns the organization, environment and permissions of the API key or session that sent the request. Every API key and every member holds `org:read`, so this works for any valid credentials.",
  access: { permission: "org:read" },
  response: {
    status: 200,
    description: "The caller's organization, environment and permissions.",
    schema: AuthContextSchema,
  },
});
