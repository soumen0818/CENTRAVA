import { describe, expect, it } from "vitest";
import { packageName } from "./index.js";

describe("@centrava/ui", () => {
  it("exposes its package name", () => {
    expect(packageName).toBe("@centrava/ui");
  });
});
