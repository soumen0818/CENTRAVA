// Meta-test: what the server mounts and what the contract (OpenAPI) says must be the same set.
// Every handler has a `@Route` contract or an explicit `@WithoutContract` reason, declares its
// access (permission or public), and every contract in ROUTES is mounted exactly once.
import { ROUTES, type RouteContract } from "@centrava/schemas";
import { METHOD_METADATA, PATH_METADATA } from "@nestjs/common/constants.js";
import type { NestExpressApplication } from "@nestjs/platform-express";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { AppModule } from "../app.module.js";
import { handlersWithoutAccess } from "../auth/access.js";
import { createTestApp } from "../test-support/app.js";
import { testApiEnv } from "../test-support/env.js";
import { ROUTE_CONTRACT, ROUTE_EXEMPTION, toExpressPath } from "./route.js";

interface Handler {
  name: string;
  contract: RouteContract | undefined;
  exemption: string | undefined;
}

function handlersOf(controller: new (...args: never[]) => unknown): Handler[] {
  const prototype = controller.prototype as Record<string, unknown>;
  return Object.getOwnPropertyNames(prototype)
    .filter((name) => name !== "constructor" && typeof prototype[name] === "function")
    .map((name) => prototype[name] as object)
    .filter((fn) => Reflect.getMetadata(METHOD_METADATA, fn) !== undefined)
    .map((fn) => ({
      name: `${controller.name}.${(fn as { name: string }).name}`,
      contract: Reflect.getMetadata(ROUTE_CONTRACT, fn) as RouteContract | undefined,
      exemption: Reflect.getMetadata(ROUTE_EXEMPTION, fn) as string | undefined,
    }));
}

/** Method + path of every route the Express router actually serves. */
function mountedRoutes(app: NestExpressApplication): string[] {
  const router = (
    app.getHttpAdapter().getInstance() as unknown as {
      router: { stack: { route?: { path: string; methods: Record<string, boolean> } }[] };
    }
  ).router;
  return router.stack.flatMap((layer) =>
    layer.route === undefined ? [] : Object.keys(layer.route.methods).map((method) => `${method} ${layer.route?.path}`),
  );
}

describe("route table", () => {
  const controllers = (AppModule.register(testApiEnv()).controllers ?? []) as (new (...args: never[]) => unknown)[];
  const handlers = controllers.flatMap(handlersOf);
  let app: NestExpressApplication;

  beforeAll(async () => {
    app = await createTestApp();
  });

  afterAll(async () => {
    await app.close();
  });

  it("controllers have no path prefix of their own (contract paths are complete)", () => {
    for (const controller of controllers)
      expect(Reflect.getMetadata(PATH_METADATA, controller), controller.name).toBe("/");
  });

  it("every handler has a contract or a stated reason not to", () => {
    for (const handler of handlers) {
      expect(handler.contract !== undefined || (handler.exemption?.length ?? 0) > 0, handler.name).toBe(true);
      expect(handler.contract !== undefined && handler.exemption !== undefined, handler.name).toBe(false);
    }
  });

  it("every handler declares who may call it: a contract permission or a public reason", () => {
    // Deny by default (security-architecture.md §2.1): an undeclared handler fails here, in CI.
    expect(handlersWithoutAccess(controllers)).toEqual([]);
  });

  it("the contracts mounted are exactly the contracts in ROUTES (the OpenAPI document)", () => {
    const mounted = handlers.flatMap((handler) =>
      handler.contract === undefined ? [] : [handler.contract.operationId],
    );
    expect([...mounted].sort()).toEqual(ROUTES.map((route) => route.operationId).sort());
  });

  it("each contract is served at its method and path, once", () => {
    const served = mountedRoutes(app);
    for (const route of ROUTES) {
      const key = `${route.method} ${toExpressPath(route.path)}`;
      expect(
        served.filter((entry) => entry === key),
        key,
      ).toHaveLength(1);
    }
  });
});
