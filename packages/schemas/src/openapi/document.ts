// Builds the OpenAPI 3.1 document from the route contracts (ADR-0011). The result is committed as
// `packages/schemas/openapi.json`, served by the API at `/v1/openapi.json`, and checked in CI so the
// committed file can never drift from the code.
import { createDocument, type ZodOpenApiOperationObject, type ZodOpenApiResponsesObject } from "zod-openapi";
import {
  type RouteContract,
  routeErrorCodes,
  routeIdempotency,
  routePermission,
  routeRateLimited,
} from "../contract/route.js";
import { ERROR_CATALOGUE, type ErrorCode } from "../errors/catalogue.js";
import { PROBLEM_CONTENT_TYPE, ProblemSchema } from "../errors/problem.js";
import { ROUTE_TAGS, ROUTES } from "../routes/index.js";

/** Version of the API contract (not of the software). `/v1` stays until a breaking change. */
export const API_CONTRACT_VERSION = "0.1.0";

export type OpenApiDocument = ReturnType<typeof createDocument>;

const REQUEST_ID_HEADER_REF = { $ref: "#/components/headers/RequestId" } as const;
const RATE_LIMIT_HEADERS = {
  "RateLimit-Policy": { $ref: "#/components/headers/RateLimitPolicy" },
  RateLimit: { $ref: "#/components/headers/RateLimit" },
} as const;

const DESCRIPTION = [
  "Centrava attributes incoming Stellar deposits to your customers, books them in a double-entry ledger and reconciles the ledger with the chain.",
  "",
  "**Status:** pre-release and testnet only. Do not use it with real funds.",
  "",
  '- Amounts are strings of raw integer units (`"amount": "1250000000"`), never JSON numbers.',
  "- Errors are RFC 9457 problem documents (`application/problem+json`) with a stable `code`; see the error catalogue.",
  "- Every response has a `Centrava-Request-Id` header. Quote it when you report a problem.",
  "- Authenticate with an API key: `Authorization: Bearer ck_test_…`. Each operation names the permission it needs (`x-centrava-permission`).",
].join("\n");

/** API key or dashboard session: either satisfies a protected operation. */
const PROTECTED_SECURITY = [{ apiKey: [] }, { session: [] }];

/** One response per error status; the description lists the codes so the reference shows them. */
function errorResponses(codes: readonly ErrorCode[]): ZodOpenApiResponsesObject {
  const byStatus = new Map<number, ErrorCode[]>();
  for (const code of codes) {
    const status = ERROR_CATALOGUE[code].status;
    byStatus.set(status, [...(byStatus.get(status) ?? []), code]);
  }
  const responses: ZodOpenApiResponsesObject = {};
  for (const [status, statusCodes] of [...byStatus].sort(([a], [b]) => a - b)) {
    const list = statusCodes.map((code) => `\`${code}\`: ${ERROR_CATALOGUE[code].title}`).join("; ");
    responses[`${status}` as `4${string}`] = {
      description: list,
      headers: {
        "Centrava-Request-Id": REQUEST_ID_HEADER_REF,
        ...(status === 429
          ? { "Retry-After": { $ref: "#/components/headers/RetryAfter" }, ...RATE_LIMIT_HEADERS }
          : {}),
      },
      content: { [PROBLEM_CONTENT_TYPE]: { schema: ProblemSchema } },
    };
  }
  return responses;
}

/** IETF Idempotency-Key header draft: a structured-field string, so the value is quoted. */
function idempotencyKeyParameter(required: boolean) {
  return {
    name: "Idempotency-Key",
    in: "header" as const,
    required,
    description:
      "A random value (a UUID) chosen by you for this request, as a quoted string. Retrying with the same key within 24 hours returns the stored response (with `Idempotent-Replayed: true`) instead of running the request again. Only successful responses are stored.",
    schema: { type: "string" as const, minLength: 3, maxLength: 257 },
    example: '"8e03978e-40d5-43e8-bc93-6894a57f9324"',
  };
}

function operation(route: RouteContract): ZodOpenApiOperationObject {
  const { request, response } = route;
  const success = {
    description: response.description,
    headers: { "Centrava-Request-Id": REQUEST_ID_HEADER_REF, ...(routeRateLimited(route) ? RATE_LIMIT_HEADERS : {}) },
    ...(response.schema === undefined ? {} : { content: { "application/json": { schema: response.schema } } }),
  };
  const permission = routePermission(route);
  const idempotency = routeIdempotency(route);
  const headers = [
    ...(permission === undefined
      ? []
      : [{ $ref: "#/components/parameters/Environment" }, { $ref: "#/components/parameters/Organization" }]),
    ...(idempotency === "optional" ? [{ $ref: "#/components/parameters/IdempotencyKey" }] : []),
    ...(idempotency === "required" ? [{ $ref: "#/components/parameters/IdempotencyKeyRequired" }] : []),
  ];
  return {
    operationId: route.operationId,
    summary: route.summary,
    ...(route.description === undefined ? {} : { description: route.description }),
    tags: [route.tag],
    security: permission === undefined ? [] : PROTECTED_SECURITY,
    ...(permission === undefined ? {} : { "x-centrava-permission": permission }),
    ...(headers.length === 0 ? {} : { parameters: headers }),
    ...(request?.params === undefined && request?.query === undefined
      ? {}
      : {
          requestParams: {
            ...(request.params === undefined ? {} : { path: request.params }),
            ...(request.query === undefined ? {} : { query: request.query }),
          },
        }),
    ...(request?.body === undefined
      ? {}
      : {
          requestBody: {
            // A body that may be left out entirely (every field optional, e.g. rotate-secret).
            required: !request.body.safeParse(undefined).success,
            content: { "application/json": { schema: request.body } },
          },
        }),
    responses: {
      [`${response.status}`]: success,
      ...(response.existing === undefined
        ? {}
        : { [`${response.existing.status}`]: { ...success, description: response.existing.description } }),
      ...errorResponses(routeErrorCodes(route)),
    },
  };
}

export function buildOpenApiDocument(routes: readonly RouteContract[] = ROUTES): OpenApiDocument {
  const paths: Record<string, Record<string, ZodOpenApiOperationObject>> = {};
  for (const route of routes) {
    const item = paths[route.path] ?? {};
    paths[route.path] = item;
    if (item[route.method] !== undefined) {
      throw new Error(`duplicate route ${route.method.toUpperCase()} ${route.path}`);
    }
    item[route.method] = operation(route);
  }
  const operationIds = routes.map((route) => route.operationId);
  const duplicate = operationIds.find((id, index) => operationIds.indexOf(id) !== index);
  if (duplicate !== undefined) throw new Error(`duplicate operationId ${duplicate}`);

  return createDocument(
    {
      openapi: "3.1.1",
      info: {
        title: "Centrava API",
        version: API_CONTRACT_VERSION,
        description: DESCRIPTION,
        license: { name: "AGPL-3.0-only", identifier: "AGPL-3.0-only" },
      },
      // Relative: the document is served by the API itself, so "try it" calls the same server.
      servers: [{ url: "/", description: "This server" }],
      tags: [...ROUTE_TAGS],
      paths,
      components: {
        securitySchemes: {
          apiKey: {
            type: "http",
            scheme: "bearer",
            description:
              "An API key (`ck_test_…` for testnet, `ck_live_…` for mainnet), created in the dashboard. The key decides the organization and environment.",
          },
          session: {
            type: "apiKey",
            in: "cookie",
            name: "centrava.session_token",
            description:
              "The dashboard's session (from `/v1/auth/sign-in/email`). Requests must also send `Centrava-Environment` (and usually `Centrava-Organization`), and requests that change data must come from the dashboard's origin.",
          },
        },
        parameters: {
          Environment: {
            name: "Centrava-Environment",
            in: "header",
            required: false,
            description:
              "Dashboard sessions only, and then required: the environment to act in. With an API key it may be left out; if sent, it must match the key.",
            schema: { type: "string", enum: ["testnet", "mainnet"] },
          },
          Organization: {
            name: "Centrava-Organization",
            in: "header",
            required: false,
            description:
              "Dashboard sessions: the organization to act in (`org_…`), which must be one you belong to. Without it, the session's active organization is used. With an API key it may be left out; if sent, it must match the key.",
            schema: { type: "string", examples: ["org_01jfzq3v8se6fa5gq2k1v0m3xd"] },
          },
          IdempotencyKey: idempotencyKeyParameter(false),
          IdempotencyKeyRequired: idempotencyKeyParameter(true),
        },
        headers: {
          RateLimitPolicy: {
            description:
              "The rate-limit policy that applies (IETF draft-ietf-httpapi-ratelimit-headers-12): name, quota `q` (requests at once) and window `w` (seconds to refill from empty). Policies: `api_key` and `member` (per key, per signed-in member), `ip` (public routes, per client address), `auth_failure` (failed authentication, per client address).",
            schema: { type: "string", examples: ['"api_key";q=100;w=4'] },
          },
          RateLimit: {
            description: "Requests left now (`a`) and seconds until the budget is full again (`w`).",
            schema: { type: "string", examples: ['"api_key";a=99;w=1'] },
          },
          RetryAfter: {
            description: "Seconds to wait before retrying.",
            schema: { type: "string", examples: ["1"] },
          },
          RequestId: {
            description: "Unique ID of this request (`req_…`). Also in the logs and in error documents.",
            schema: { type: "string", examples: ["req_01jfzq3v8se6fa5gq2k1v0m3xd"] },
          },
        },
      },
    },
    {
      override: ({ zodSchema, jsonSchema, io }) => {
        // Responses may gain fields without a new API version, so response objects must not say
        // `additionalProperties: false` (strict generated clients would reject the new fields).
        // Request objects are strict on purpose and keep it.
        const def = zodSchema._zod.def;
        if (io === "output" && def.type === "object" && def.catchall === undefined) {
          delete jsonSchema.additionalProperties;
        }
      },
    },
  );
}
