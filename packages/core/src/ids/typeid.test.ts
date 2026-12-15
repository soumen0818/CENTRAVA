import fc from "fast-check";
import { describe, expect, it } from "vitest";
import invalid from "../../test/fixtures/typeid-spec/invalid.json" with { type: "json" };
import valid from "../../test/fixtures/typeid-spec/valid.json" with { type: "json" };
import { isDomainError } from "../errors/domain-error.js";
import { decodeTypeId, encodeTypeId } from "./typeid.js";

describe("TypeID specification v0.3.0 test vectors", () => {
  it.each(valid)("valid: $name", ({ typeid, prefix, uuid }) => {
    expect(encodeTypeId(prefix, uuid)).toBe(typeid);
    expect(decodeTypeId(typeid)).toEqual({ prefix, uuid });
  });

  it.each(invalid)("invalid: $name", ({ typeid }) => {
    let error: unknown;
    try {
      decodeTypeId(typeid);
    } catch (caught) {
      error = caught;
    }
    expect(isDomainError(error, "invalid_id")).toBe(true);
  });
});

describe("encodeTypeId / decodeTypeId", () => {
  const uuidArbitrary = fc.uuid({ version: [1, 2, 3, 4, 5, 6, 7, 8] });

  it("round-trips any UUID", () => {
    fc.assert(
      fc.property(uuidArbitrary, (uuid) => {
        expect(decodeTypeId(encodeTypeId("thing", uuid))).toEqual({ prefix: "thing", uuid });
      }),
    );
  });

  it("keeps the sort order of the UUIDs", () => {
    fc.assert(
      fc.property(uuidArbitrary, uuidArbitrary, (a, b) => {
        const byUuid = Math.sign(a.localeCompare(b, "en"));
        const byTypeId = Math.sign(encodeTypeId("x", a).localeCompare(encodeTypeId("x", b), "en"));
        expect(byTypeId).toBe(byUuid);
      }),
    );
  });

  it("normalises upper-case UUID input", () => {
    expect(encodeTypeId("x", "0188BAC7-4AFA-78AA-BC3B-BD1EBA3A8E50")).toBe(
      encodeTypeId("x", "0188bac7-4afa-78aa-bc3b-bd1eba3a8e50"),
    );
  });

  it.each(["", "not-a-uuid", "0188bac74afa78aabc3bbd1eba3a8e50", "0188bac7-4afa-78aa-bc3b-bd1eba3a8e5"])(
    "rejects the malformed UUID %j",
    (uuid) => {
      expect(() => encodeTypeId("x", uuid)).toThrow(/UUID/);
    },
  );

  it.each(["Cus", "cus1", "_cus", "cus_", "a".repeat(64)])("rejects the invalid prefix %j", (prefix) => {
    expect(() => encodeTypeId(prefix, "0188bac7-4afa-78aa-bc3b-bd1eba3a8e50")).toThrow(/prefix/);
  });
});
