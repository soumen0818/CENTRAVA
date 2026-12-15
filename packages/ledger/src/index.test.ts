import { describe, expect, it } from "vitest";
import { packageName } from "./index.js";

describe("@centrava/ledger", () => {
  it("exposes its package name", () => {
    expect(packageName).toBe("@centrava/ledger");
  });
});
