import { describe, expect, it } from "vitest";
import type { z } from "zod";
import { ROUTE_TAGS, ROUTES } from "./index.js";

/** Every object reachable in a request schema must reject unknown keys (`z.strictObject`). */
function nonStrictObjects(schema: z.core.$ZodType, path: string): string[] {
  const def = schema._zod.def as z.core.$ZodTypeDef & Record<string, unknown>;
  switch (def.type) {
    case "object": {
      const shape = (def as unknown as z.core.$ZodObjectDef).shape;
      const catchall = (def as unknown as z.core.$ZodObjectDef).catchall;
      const self = catchall?._zod.def.type === "never" ? [] : [path];
      return [...self, ...Object.entries(shape).flatMap(([key, child]) => nonStrictObjects(child, `${path}.${key}`))];
    }
    case "optional":
    case "nullable":
    case "default":
    case "readonly":
      return nonStrictObjects((def as unknown as { innerType: z.core.$ZodType }).innerType, path);
    case "array":
      return nonStrictObjects((def as unknown as z.core.$ZodArrayDef).element, `${path}[]`);
    case "union":
      return (def as unknown as z.core.$ZodUnionDef).options.flatMap((option, i) =>
        nonStrictObjects(option, `${path}|${i}`),
      );
    default:
      return [];
  }
}

describe("route contracts", () => {
  it("have unique operation IDs and method + path pairs", () => {
    const ids = ROUTES.map((route) => route.operationId);
    expect(new Set(ids).size).toBe(ids.length);
    const keys = ROUTES.map((route) => `${route.method} ${route.path}`);
    expect(new Set(keys).size).toBe(keys.length);
  });

  it("use camelCase operation IDs, known tags, and /v1 paths (probes excepted)", () => {
    const tags = new Set(ROUTE_TAGS.map((tag) => tag.name));
    for (const route of ROUTES) {
      expect(route.operationId).toMatch(/^[a-z][A-Za-z0-9]*$/);
      expect(tags.has(route.tag), route.operationId).toBe(true);
      if (route.tag !== "Health") expect(route.path, route.operationId).toMatch(/^\/v1\//);
      expect(route.path).toMatch(/^\/[a-z0-9\-/{}]*$/);
    }
  });

  it("reject unknown input everywhere: request objects are strict", () => {
    for (const route of ROUTES) {
      const request = route.request ?? {};
      for (const [part, schema] of Object.entries(request)) {
        if (schema !== undefined) expect(nonStrictObjects(schema, `${route.operationId}.${part}`)).toEqual([]);
      }
    }
  });

  it("name path parameters the same in the path and in the params schema", () => {
    for (const route of ROUTES) {
      const inPath = [...route.path.matchAll(/\{([a-z_]+)\}/g)].map((match) => match[1]).sort();
      const inSchema = Object.keys(route.request?.params?.shape ?? {}).sort();
      expect(inSchema, route.operationId).toEqual(inPath);
    }
  });
});
