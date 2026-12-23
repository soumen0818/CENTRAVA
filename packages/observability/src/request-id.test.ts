import { decodeTypeId } from "@centrava/core";
import { describe, expect, it } from "vitest";
import { clientRequestId, newRequestId } from "./request-id.js";

describe("newRequestId", () => {
  it("is a req_ TypeID over a UUIDv7, unique per call", () => {
    const a = newRequestId();
    const b = newRequestId();
    expect(a).toMatch(/^req_[0-7][0-9a-hjkmnp-tv-z]{25}$/);
    expect(decodeTypeId(a).uuid[14]).toBe("7");
    expect(a).not.toBe(b);
  });
});

describe("clientRequestId", () => {
  it("accepts a well-formed client ID", () => {
    expect(clientRequestId("req_01HXYZ-abc.123")).toBe("req_01HXYZ-abc.123");
    expect(clientRequestId(["first-id-0001", "second-id-0002"])).toBe("first-id-0001");
  });

  it("ignores missing, short, long or unsafe values", () => {
    for (const value of [undefined, "", "short", "x".repeat(129), "bad id with spaces", "line\nbreak-injection"]) {
      expect(clientRequestId(value)).toBeUndefined();
    }
  });
});
