import { readFile } from "node:fs/promises";
import { Validator } from "@seriousme/openapi-schema-validator";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import {
  defineRoute,
  type RouteContract,
  routeErrorCodes,
  routeIdempotency,
  routeRateLimited,
} from "../contract/route.js";
import { ERROR_CATALOGUE } from "../errors/catalogue.js";
import { ROUTES, rotateWebhookEndpointSecret } from "../routes/index.js";
import { buildOpenApiDocument } from "./document.js";

const document = buildOpenApiDocument();

/** A route with every kind of input, to exercise the generator beyond today's real routes. */
const sample = defineRoute({
  operationId: "createThing",
  method: "post",
  path: "/v1/things/{thing}",
  tag: "Health",
  summary: "Sample",
  access: { permission: "customers:write" },
  request: {
    params: z.strictObject({ thing: z.string() }),
    query: z.strictObject({ limit: z.string().optional() }),
    body: z.strictObject({ name: z.string(), tags: z.array(z.strictObject({ key: z.string() })) }),
  },
  response: {
    status: 201,
    description: "Created.",
    schema: z.object({ id: z.string(), inner: z.object({ a: z.string() }) }),
  },
  errors: ["resource_not_found", "conflict"],
});

describe("OpenAPI document", () => {
  it("is a valid OpenAPI 3.1 document", async () => {
    for (const doc of [document, buildOpenApiDocument([...ROUTES, sample])]) {
      const result = await new Validator().validate(structuredClone(doc) as unknown as Record<string, unknown>);
      expect(result.errors).toBeUndefined();
      expect(result.valid).toBe(true);
    }
  });

  it("matches the committed openapi.json (run `pnpm api:contract` after changing a contract)", async () => {
    const committed = await readFile(new URL("../../openapi.json", import.meta.url), "utf8");
    // Byte for byte, as the generator writes it (Biome must not reformat it: see biome.json).
    expect(committed).toBe(`${JSON.stringify(document, null, 2)}\n`);
  });

  it("documents every route with its success response and one problem response per error status", () => {
    for (const route of [...ROUTES, sample]) {
      const doc = buildOpenApiDocument([route]);
      const responses = doc.paths?.[route.path]?.[route.method]?.responses ?? {};
      expect(Object.keys(responses)).toContain(String(route.response.status));
      const statuses = new Set(routeErrorCodes(route).map((code) => String(ERROR_CATALOGUE[code].status)));
      for (const status of statuses) {
        expect(responses[status]?.content?.["application/problem+json"]?.schema).toEqual({
          $ref: "#/components/schemas/Problem",
        });
      }
    }
  });

  it("marks a request body required unless the route accepts none at all", () => {
    const required = (route: RouteContract) =>
      (
        JSON.parse(JSON.stringify(buildOpenApiDocument([route]))).paths[route.path][route.method].requestBody as {
          required: boolean;
        }
      ).required;
    expect(required(sample)).toBe(true);
    expect(required(rotateWebhookEndpointSecret)).toBe(false);
  });

  it("keeps request objects strict but lets response objects grow", () => {
    // Plain JSON view of the generated operation, enough for these assertions.
    type JsonSchema = { additionalProperties?: unknown; properties?: Record<string, JsonSchema> };
    type Media = { content: { "application/json": { schema: JsonSchema } } };
    const doc = JSON.parse(JSON.stringify(buildOpenApiDocument([sample])));
    const op = doc.paths["/v1/things/{thing}"].post as { requestBody: Media; responses: Record<string, Media> };
    expect(op.requestBody.content["application/json"].schema.additionalProperties).toBe(false);
    const response = op.responses["201"]?.content["application/json"].schema;
    expect(response).toBeDefined();
    expect(response).not.toHaveProperty("additionalProperties");
    expect(response?.properties?.["inner"]).toBeDefined();
    expect(response?.properties?.["inner"]).not.toHaveProperty("additionalProperties");
  });

  it("states the security of every operation: public, or an API key or session with one permission", () => {
    type Operation = { security: unknown[]; "x-centrava-permission"?: string; parameters?: unknown[] };
    const doc = JSON.parse(JSON.stringify(buildOpenApiDocument([...ROUTES, sample])));
    const op = (path: string, method: string) => doc.paths[path][method] as Operation;
    expect(op("/healthz", "get").security).toEqual([]);
    expect(op("/healthz", "get")).not.toHaveProperty("x-centrava-permission");
    const thing = op("/v1/things/{thing}", "post");
    expect(thing.security).toEqual([{ apiKey: [] }, { session: [] }]);
    expect(thing["x-centrava-permission"]).toBe("customers:write");
    expect(thing.parameters).toContainEqual({ $ref: "#/components/parameters/Environment" });
    expect(thing.parameters).toContainEqual({ $ref: "#/components/parameters/Organization" });
    expect(Object.keys(doc.components.securitySchemes)).toEqual(["apiKey", "session"]);
    // Protected operations document the authentication and authorization errors.
    expect(routeErrorCodes(sample)).toEqual(expect.arrayContaining(["unauthenticated", "permission_denied"]));
    expect(routeErrorCodes(ROUTES.find((r) => r.operationId === "getHealth") as typeof sample)).not.toContain(
      "unauthenticated",
    );
  });

  it("documents Idempotency-Key: optional on protected POST routes, required or refused when declared", () => {
    type Operation = { parameters?: unknown[] };
    const required = {
      ...sample,
      operationId: "createRequired",
      path: "/v1/required",
      idempotency: "required",
    } as const;
    const doc = JSON.parse(JSON.stringify(buildOpenApiDocument([...ROUTES, sample, required])));
    const op = (path: string, method: string) => doc.paths[path][method] as Operation;
    const optional = { $ref: "#/components/parameters/IdempotencyKey" };
    const mandatory = { $ref: "#/components/parameters/IdempotencyKeyRequired" };
    expect(op("/v1/things/{thing}", "post").parameters).toContainEqual(optional);
    expect(op("/v1/required", "post").parameters).toContainEqual(mandatory);
    expect(routeErrorCodes(sample)).toEqual(
      expect.arrayContaining(["idempotency_key_reused", "idempotency_request_in_progress"]),
    );
    expect(routeErrorCodes(sample)).not.toContain("idempotency_key_missing");
    expect(routeErrorCodes(required)).toContain("idempotency_key_missing");
    // Creating an API key returns its secret, which must never be stored: the header is refused.
    expect(op("/v1/api-keys", "post").parameters).not.toContainEqual(optional);
    expect(op("/v1/api-keys/{id}/revoke", "post").parameters).toContainEqual(optional);
    // Reads and public routes never take it, and cannot declare it.
    expect(op("/v1/api-keys", "get").parameters).not.toContainEqual(optional);
    expect(routeIdempotency({ ...sample, method: "get" })).toBe("unsupported");
    expect(() => routeIdempotency({ ...sample, access: { public: "test" }, idempotency: "required" })).toThrow(
      /only to protected POST routes/,
    );
  });

  it("documents rate limits on every route except the exempt health probes", () => {
    type Response = { headers?: Record<string, unknown> };
    const doc = JSON.parse(JSON.stringify(buildOpenApiDocument([...ROUTES, sample])));
    const responses = (path: string, method: string) => doc.paths[path][method].responses as Record<string, Response>;
    expect(Object.keys(responses("/v1/things/{thing}", "post")["201"]?.headers ?? {})).toEqual(
      expect.arrayContaining(["RateLimit-Policy", "RateLimit"]),
    );
    expect(Object.keys(responses("/v1/things/{thing}", "post")["429"]?.headers ?? {})).toContain("Retry-After");
    expect(routeErrorCodes(sample)).toContain("rate_limited");
    const health = ROUTES.find((r) => r.operationId === "getHealth") as typeof sample;
    expect(routeRateLimited(health)).toBe(false);
    expect(routeErrorCodes(health)).not.toContain("rate_limited");
    expect(responses("/healthz", "get")["200"]?.headers).not.toHaveProperty("RateLimit");
    // Authenticated callers always have a budget, and an exemption must say why.
    expect(() => routeRateLimited({ ...sample, rateLimit: { exempt: "fast" } })).toThrow(/only public routes/);
    expect(() => routeRateLimited({ ...health, rateLimit: { exempt: " " } })).toThrow(/needs a reason/);
  });

  it("rejects duplicate routes and operation IDs", () => {
    expect(() => buildOpenApiDocument([sample, sample])).toThrow(/duplicate route/);
    expect(() => buildOpenApiDocument([sample, { ...sample, method: "put" }])).toThrow(/duplicate operationId/);
  });
});
