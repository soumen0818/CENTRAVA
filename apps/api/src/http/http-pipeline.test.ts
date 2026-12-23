import { readFile } from "node:fs/promises";
import { DomainError } from "@centrava/core";
import { defineRoute, type RouteInput, type RouteOutput } from "@centrava/schemas";
import { Controller } from "@nestjs/common";
import type { NestExpressApplication } from "@nestjs/platform-express";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { z } from "zod";
import { REFERENCE_CSP, SCALAR_SCRIPT_INTEGRITY, SCALAR_SCRIPT_URL } from "../reference/api-reference.controller.js";
import { createTestApp } from "../test-support/app.js";
import { ApiError } from "./api-error.js";
import { Input, Route } from "./route.js";

// Test-only contracts exercising every kind of input. Not part of the real API.
const createThing = defineRoute({
  operationId: "createThing",
  method: "post",
  path: "/v1/test-things/{thing}",
  tag: "Health",
  summary: "Test route",
  access: { public: "test route" },
  request: {
    params: z.strictObject({ thing: z.string().regex(/^thg_[a-z0-9]{4,}$/) }),
    query: z.strictObject({ "created[gte]": z.string().optional(), mode: z.enum(["a", "b"]).optional() }),
    body: z.strictObject({ name: z.string().min(1).max(20), amount: z.string().regex(/^[0-9]{1,39}$/) }),
  },
  response: { status: 201, description: "Created.", schema: z.object({ id: z.string(), name: z.string() }) },
});

const failThing = defineRoute({
  operationId: "failThing",
  method: "get",
  path: "/v1/test-failures/{kind}",
  tag: "Health",
  summary: "Throws on purpose",
  access: { public: "test route" },
  request: { params: z.strictObject({ kind: z.string() }) },
  response: { status: 200, description: "Never.", schema: z.object({ ok: z.boolean() }) },
});

const SECRET_MESSAGE = "connection to db-internal.example:5432 failed for password=hunter2";

@Controller()
class TestThingsController {
  @Route(createThing)
  create(@Input() input: RouteInput<typeof createThing>): RouteOutput<typeof createThing> {
    // `internal_note` is not in the response schema: it must never reach the client.
    return {
      id: input.params.thing,
      name: `${input.body.name}|${input.query["created[gte]"] ?? ""}`,
      internal_note: "x",
    } as RouteOutput<typeof createThing>;
  }

  @Route(failThing)
  fail(@Input() input: RouteInput<typeof failThing>): RouteOutput<typeof failThing> {
    switch (input.params.kind) {
      case "not-found":
        throw new DomainError("resource_not_found", "No such thing.");
      case "invariant":
        throw new DomainError("invariant_violation", `ledger unbalanced: ${SECRET_MESSAGE}`);
      case "rate":
        throw new ApiError("rate_limited", "Slow down.", { headers: { "Retry-After": "7" } });
      case "bad-response":
        return { ok: "yes" } as unknown as RouteOutput<typeof failThing>;
      default:
        throw new Error(SECRET_MESSAGE);
    }
  }
}

describe("HTTP pipeline", () => {
  let app: NestExpressApplication;
  const http = () => request(app.getHttpServer());

  beforeAll(async () => {
    app = await createTestApp({ controllers: [TestThingsController] });
  });

  afterAll(async () => {
    await app.close();
  });

  /** Common assertions for every problem response. */
  function expectProblem(res: request.Response, status: number, code: string): void {
    expect(res.status).toBe(status);
    expect(res.headers["content-type"]).toMatch(/^application\/problem\+json/);
    expect(res.body).toMatchObject({ status, code, type: expect.stringMatching(new RegExp(`errors\\.md#${code}$`)) });
    expect(res.body.title).toEqual(expect.any(String));
    expect(res.body.detail).toEqual(expect.any(String));
    expect(res.body.request_id).toBe(res.headers["centrava-request-id"]);
    expect(res.body.request_id).toMatch(/^req_[0-9a-z]{26}$/);
  }

  describe("valid requests", () => {
    it("passes validated input to the handler and serializes the response through the contract", async () => {
      const res = await http()
        .post("/v1/test-things/thg_abcd?created%5Bgte%5D=2026-12-01")
        .send({ name: "widget", amount: "1250000000" });
      expect(res.status).toBe(201);
      expect(res.headers["content-type"]).toMatch(/^application\/json/);
      expect(res.body).toEqual({ id: "thg_abcd", name: "widget|2026-12-01" });
    });
  });

  describe("invalid input → 400 problem+json with a code (P5-T01 acceptance)", () => {
    it("reports each invalid body field", async () => {
      const res = await http().post("/v1/test-things/thg_abcd").send({ name: "", amount: 12 });
      expectProblem(res, 400, "validation_failed");
      expect(res.body.detail).toBe("2 fields failed validation.");
      expect(res.body.errors).toEqual([
        { field: "body.name", code: "too_small", message: expect.any(String) },
        { field: "body.amount", code: "invalid_type", message: expect.any(String) },
      ]);
    });

    it("reports a missing body as required", async () => {
      const res = await http().post("/v1/test-things/thg_abcd");
      expectProblem(res, 400, "validation_failed");
      expect(res.body.errors).toEqual([{ field: "body", code: "required", message: "Required" }]);
    });

    it("validates path parameters and query values", async () => {
      const res = await http().post("/v1/test-things/nope?mode=c").send({ name: "a", amount: "1" });
      expectProblem(res, 400, "validation_failed");
      expect(res.body.errors.map((e: { field: string }) => e.field)).toEqual(["params.thing", "query.mode"]);
    });

    it("rejects a repeated query parameter instead of picking one value", async () => {
      const res = await http().post("/v1/test-things/thg_abcd?mode=a&mode=b").send({ name: "a", amount: "1" });
      expectProblem(res, 400, "validation_failed");
      expect(res.body.errors).toEqual([{ field: "query.mode", code: "invalid_value", message: expect.any(String) }]);
    });

    it("rejects unknown body fields and query parameters, never ignoring them", async () => {
      const body = await http().post("/v1/test-things/thg_abcd").send({ name: "a", amount: "1", amout: "2" });
      expectProblem(body, 400, "unknown_parameter");
      expect(body.body.errors).toEqual([{ field: "body.amout", code: "unknown_field", message: "Unknown field" }]);

      const query = await http().get("/healthz?verbose=1");
      expectProblem(query, 400, "unknown_parameter");
      expect(query.body.errors).toEqual([{ field: "query.verbose", code: "unknown_field", message: "Unknown field" }]);
    });

    it("rejects malformed JSON", async () => {
      const res = await http()
        .post("/v1/test-things/thg_abcd")
        .set("content-type", "application/json")
        .send('{"name": "a",');
      expectProblem(res, 400, "invalid_request");
      expect(res.body.detail).toBe("The request body is not valid JSON.");
    });

    it("rejects a body on an endpoint that takes none", async () => {
      const res = await http().get("/healthz").set("content-type", "application/json").send('{"a":1}');
      expectProblem(res, 400, "invalid_request");
    });

    it("rejects bodies that are not JSON (415) or too large (413)", async () => {
      const form = await http().post("/v1/test-things/thg_abcd").type("form").send("name=a&amount=1");
      expectProblem(form, 415, "unsupported_media_type");

      const large = await http()
        .post("/v1/test-things/thg_abcd")
        .send({ name: "a", amount: "1", padding: "x".repeat(110 * 1024) });
      expectProblem(large, 413, "payload_too_large");
    });
  });

  describe("errors raised by handlers and by the framework", () => {
    it("unknown routes are route_not_found", async () => {
      expectProblem(await http().get("/v1/does-not-exist"), 404, "route_not_found");
      expectProblem(await http().delete("/healthz"), 404, "route_not_found");
    });

    it("domain errors keep their code and client-safe message", async () => {
      const res = await http().get("/v1/test-failures/not-found");
      expectProblem(res, 404, "resource_not_found");
      expect(res.body.detail).toBe("No such thing.");
    });

    it("API errors can add headers (Retry-After)", async () => {
      const res = await http().get("/v1/test-failures/rate");
      expectProblem(res, 429, "rate_limited");
      expect(res.headers["retry-after"]).toBe("7");
    });

    it("unexpected errors and broken invariants are internal_error without internals", async () => {
      for (const kind of ["crash", "invariant", "bad-response"]) {
        const res = await http().get(`/v1/test-failures/${kind}`);
        expectProblem(res, 500, "internal_error");
        expect(res.body.detail).toBe("An unexpected error occurred. It was logged with this request ID.");
        expect(res.text).not.toMatch(/hunter2|db-internal|stack|\.ts:/);
      }
    });

    it("keeps the client's request ID separate from ours", async () => {
      const res = await http().get("/v1/test-failures/not-found").set("x-request-id", "client-chosen-id-1");
      expect(res.headers["x-request-id"]).toBe("client-chosen-id-1");
      expect(res.body.request_id).not.toBe("client-chosen-id-1");
    });
  });

  describe("security headers", () => {
    it("sends a deny-all policy, no-store and the standard helmet headers on API responses", async () => {
      for (const res of [await http().get("/healthz"), await http().get("/v1/does-not-exist")]) {
        expect(res.headers["content-security-policy"]).toBe(
          "default-src 'none';base-uri 'none';form-action 'none';frame-ancestors 'none'",
        );
        expect(res.headers["cache-control"]).toBe("no-store");
        expect(res.headers["x-content-type-options"]).toBe("nosniff");
        expect(res.headers["strict-transport-security"]).toMatch(/max-age=\d+/);
        expect(res.headers["cross-origin-resource-policy"]).toBe("same-origin");
        expect(res.headers["referrer-policy"]).toBe("no-referrer");
        expect(res.headers["x-frame-options"]).toBe("DENY");
      }
    });
  });

  describe("API reference", () => {
    it("serves the committed OpenAPI document at /v1/openapi.json", async () => {
      const res = await http().get("/v1/openapi.json");
      expect(res.status).toBe(200);
      expect(res.headers["content-type"]).toMatch(/^application\/json/);
      const committed = JSON.parse(
        await readFile(new URL("../../../../packages/schemas/openapi.json", import.meta.url), "utf8"),
      );
      expect(res.body).toEqual(committed);
    });

    it("serves the Scalar page with a pinned, integrity-checked script and a narrow policy", async () => {
      const res = await http().get("/v1/reference");
      expect(res.status).toBe(200);
      expect(res.headers["content-type"]).toMatch(/^text\/html/);
      expect(res.headers["content-security-policy"]).toBe(REFERENCE_CSP);
      expect(REFERENCE_CSP).toContain("connect-src 'self'");
      expect(REFERENCE_CSP).not.toMatch(/script-src[^;]*'unsafe-inline'/);
      expect(res.text).toContain(
        `src="${SCALAR_SCRIPT_URL}" integrity="${SCALAR_SCRIPT_INTEGRITY}" crossorigin="anonymous"`,
      );
      expect(SCALAR_SCRIPT_URL).toMatch(/@\d+\.\d+\.\d+\//);
      expect(res.text).toContain("&quot;telemetry&quot;:false");
      expect(res.text).toContain("&quot;agent&quot;:{&quot;disabled&quot;:true}");
      // No inline script with code: the configuration is a data attribute.
      expect(res.text).not.toMatch(/<script(?![^>]*\bsrc=)[^>]*>[^<]+<\/script>/);
    });
  });
});
