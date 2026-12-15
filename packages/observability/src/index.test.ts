import { describe, expect, it } from "vitest";
import { packageName } from "./index.js";

describe("@centrava/observability", () => {
  it("exposes its package name", () => {
    expect(packageName).toBe("@centrava/observability");
  });
});
