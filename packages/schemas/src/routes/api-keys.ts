// API keys (security-architecture.md §1.2). Created, listed and revoked from the dashboard only:
// the `api_keys:*` permissions can never be given to a key, so no key can mint another.
import { z } from "zod";
import { API_KEY_PERMISSIONS, type Permission } from "../access/permissions.js";
import { listOf, paginationQuery, publicId, timestamp } from "../contract/common.js";
import { defineRoute } from "../contract/route.js";

const grantable = [...API_KEY_PERMISSIONS] as [Permission, ...Permission[]];

const apiKeyFields = {
  id: publicId("key"),
  object: z.literal("api_key"),
  name: z.string().meta({ examples: ["Backend (production)"] }),
  environment: z
    .enum(["testnet", "mainnet"])
    .meta({ description: "`ck_test_` keys are testnet, `ck_live_` keys mainnet." }),
  prefix: z.string().meta({ description: "First part of the key, safe to show.", examples: ["ck_test_7Hq2Lm9x"] }),
  last4: z.string().meta({ description: "Last 4 characters of the key.", examples: ["kP3d"] }),
  permissions: z.array(z.enum(grantable)),
  status: z.enum(["active", "revoked", "expired"]),
  created_at: timestamp,
  last_used_at: timestamp.nullable().meta({ description: "Updated at most once a minute." }),
  expires_at: timestamp.nullable(),
  revoked_at: timestamp.nullable(),
};

export const ApiKeySchema = z
  .object(apiKeyFields)
  .meta({ id: "ApiKey", description: "An API key, without its secret." });

export const CreatedApiKeySchema = z
  .object({
    ...apiKeyFields,
    secret: z.string().meta({
      description: "The full key. Shown only in this response: store it in your secret manager now.",
      examples: ["ck_test_7Hq2Lm9x_Wk1…"],
    }),
  })
  .meta({ id: "CreatedApiKey", description: "A new API key, including its secret (this one time only)." });

export const ApiKeyListSchema = listOf(ApiKeySchema, "ApiKeyList");

export const createApiKey = defineRoute({
  operationId: "createApiKey",
  method: "post",
  path: "/v1/api-keys",
  tag: "API keys",
  summary: "Create an API key",
  description:
    "Dashboard session only, signed in within the last 10 minutes. The key works in the session's environment. It can hold only permissions an API key may have, and only ones the member holds. The secret is returned once.",
  access: { permission: "api_keys:write" },
  request: {
    body: z.strictObject({
      name: z
        .string()
        .trim()
        .min(1)
        .max(100)
        .meta({ description: "What the key is for, to tell keys apart.", examples: ["Backend (production)"] }),
      permissions: z
        .array(z.enum(grantable))
        .min(1)
        .refine((list) => new Set(list).size === list.length, { message: "permissions must not repeat" })
        .meta({ description: "What the key may do (see the presets in the dashboard)." }),
      expires_at: timestamp.optional().meta({ description: "When the key stops working. Leave out for no expiry." }),
    }),
  },
  response: { status: 201, description: "The new key, with its secret.", schema: CreatedApiKeySchema },
  errors: ["reauthentication_required"],
  // A stored response would keep the secret for 24 hours; the secret must exist only in this reply.
  idempotency: { unsupported: "the response contains the key's secret, which is never stored" },
});

export const listApiKeys = defineRoute({
  operationId: "listApiKeys",
  method: "get",
  path: "/v1/api-keys",
  tag: "API keys",
  summary: "List API keys",
  description:
    "Every key of the organization in the current environment, revoked and expired ones included. Never the secret.",
  access: { permission: "api_keys:read" },
  request: { query: z.strictObject(paginationQuery("key")) },
  response: { status: 200, description: "A page of keys.", schema: ApiKeyListSchema },
});

export const revokeApiKey = defineRoute({
  operationId: "revokeApiKey",
  method: "post",
  path: "/v1/api-keys/{id}/revoke",
  tag: "API keys",
  summary: "Revoke an API key",
  description:
    "The key stops working on the next request (keys are never cached). Revoking a revoked key changes nothing and returns it.",
  access: { permission: "api_keys:write" },
  request: { params: z.strictObject({ id: publicId("key") }) },
  response: { status: 200, description: "The revoked key.", schema: ApiKeySchema },
  errors: ["resource_not_found"],
});
