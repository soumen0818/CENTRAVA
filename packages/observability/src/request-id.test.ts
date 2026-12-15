import { describe, expect, it } from "vitest";
import { resolveRequestId } from "./request-id.js";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

describe("resolveRequestId", () => {
  it("keeps a well-formed incoming ID", () => {
    expect(resolveRequestId("req_01HXYZ-abc.123")).toBe("req_01HXYZ-abc.123");
  });
  it("generates a UUID when the header is missing", () => {
    expect(resolveRequestId(undefined)).toMatch(UUID);
  });
  it.each(["short", "has space here", "bad\nnewline-injection", "x".repeat(129)])(
    "replaces malformed value %#",
    (v) => {
      expect(resolveRequestId(v)).toMatch(UUID);
    },
  );
});
