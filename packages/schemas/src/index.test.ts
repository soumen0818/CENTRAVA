import { describe, expect, it } from "vitest";
import { packageName } from "./index.js";

describe("@centrava/schemas", () => {
  it("exposes its package name", () => {
    expect(packageName).toBe("@centrava/schemas");
  });
});
