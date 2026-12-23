// Deny by default: what the guard does with undeclared, public and protected handlers, and how the
// meta-test catches an undeclared one before it ships.
import { defineRoute } from "@centrava/schemas";
import { Controller, Get } from "@nestjs/common";
import type { NestExpressApplication } from "@nestjs/platform-express";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { z } from "zod";
import { Route, WithoutContract } from "../http/route.js";
import { createTestApp } from "../test-support/app.js";
import { accessOf, handlersWithoutAccess, Public } from "./access.js";

const protectedRoute = defineRoute({
  operationId: "testProtected",
  method: "get",
  path: "/v1/test-protected",
  tag: "Health",
  summary: "Protected test route",
  access: { permission: "deposits:read" },
  response: { status: 200, description: "OK.", schema: z.object({ ok: z.literal(true) }) },
});

@Controller()
class UndeclaredController {
  /** Forgot to declare access: must be caught by the meta-test and denied at runtime. */
  @Get("/v1/test-undeclared")
  undeclared() {
    return { leaked: true };
  }
}

@Controller()
class DeclaredController {
  @Get("/v1/test-public")
  @WithoutContract("test")
  @Public("test")
  open() {
    return { ok: true };
  }

  @Route(protectedRoute)
  guarded() {
    return { ok: true };
  }
}

describe("handlersWithoutAccess (the meta-test)", () => {
  it("reports an undeclared handler and accepts declared ones", () => {
    expect(handlersWithoutAccess([UndeclaredController, DeclaredController])).toEqual([
      "UndeclaredController.undeclared",
    ]);
  });

  it("treats conflicting or empty declarations as undeclared", () => {
    class Conflicting {
      @Route(protectedRoute)
      @Public("also public?")
      both() {}

      @Get("/x")
      @Public("  ")
      blank() {}
    }
    expect(accessOf(Conflicting.prototype.both)).toBeUndefined();
    expect(accessOf(Conflicting.prototype.blank)).toBeUndefined();
    expect(handlersWithoutAccess([Conflicting])).toEqual(["Conflicting.both", "Conflicting.blank"]);
  });
});

describe("AccessGuard", () => {
  let app: NestExpressApplication;

  beforeAll(async () => {
    app = await createTestApp({ controllers: [UndeclaredController, DeclaredController] });
  });

  afterAll(async () => {
    await app.close();
  });

  it("denies an undeclared handler", async () => {
    const response = await request(app.getHttpServer()).get("/v1/test-undeclared");
    expect(response.status).toBe(403);
    expect(response.body.code).toBe("permission_denied");
    expect(JSON.stringify(response.body)).not.toContain("leaked");
  });

  it("lets anyone call a public handler", async () => {
    expect((await request(app.getHttpServer()).get("/v1/test-public")).status).toBe(200);
  });

  it("asks for credentials on a protected handler, with a WWW-Authenticate challenge", async () => {
    const response = await request(app.getHttpServer()).get("/v1/test-protected");
    expect(response.status).toBe(401);
    expect(response.body.code).toBe("unauthenticated");
    expect(response.headers["www-authenticate"]).toBe('Bearer realm="Centrava"');
  });

  it("rejects a malformed or made-up API key without touching the database", async () => {
    for (const authorization of ["Basic abc", "Bearer", "Bearer ck_test_abc", "bearer ck_test_x"]) {
      const response = await request(app.getHttpServer()).get("/v1/test-protected").set("Authorization", authorization);
      expect(response.status, authorization).toBe(401);
      expect(response.body.code).toBe("unauthenticated");
    }
  });
});
