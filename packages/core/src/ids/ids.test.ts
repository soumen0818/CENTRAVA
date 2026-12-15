import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { isDomainError } from "../errors/domain-error.js";
import { ID_PREFIXES, isPublicId, newId, newUuid, parsePublicId, toPublicId, type Uuid } from "./ids.js";
import { isValidTypeIdPrefix } from "./typeid.js";

const prefixes = Object.values(ID_PREFIXES);

describe("ID_PREFIXES", () => {
  it("are valid TypeID prefixes", () => {
    for (const prefix of prefixes) expect(isValidTypeIdPrefix(prefix)).toBe(true);
  });

  it("are unique", () => {
    expect(new Set(prefixes).size).toBe(prefixes.length);
  });
});

describe("newUuid", () => {
  it("creates RFC 9562 version 7 UUIDs", () => {
    expect(newUuid()).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  });

  it("creates IDs that sort in creation order", () => {
    const ids = Array.from({ length: 1000 }, () => newId("dep").id);
    expect([...ids].sort()).toEqual(ids);
  });
});

describe("parsePublicId", () => {
  it("returns the UUID of a public ID with the expected prefix", () => {
    const { uuid, id } = newId("cus");
    expect(id.startsWith("cus_")).toBe(true);
    expect(parsePublicId("cus", id)).toBe(uuid);
  });

  it("round-trips any UUID for every prefix", () => {
    fc.assert(
      fc.property(fc.uuid({ version: 7 }), fc.constantFrom(...prefixes), (uuid, prefix) => {
        expect(parsePublicId(prefix, toPublicId(prefix, uuid as Uuid))).toBe(uuid);
      }),
    );
  });

  it("rejects an ID of another kind", () => {
    const { id } = newId("dep");
    let error: unknown;
    try {
      parsePublicId("cus", id);
    } catch (caught) {
      error = caught;
    }
    expect(isDomainError(error, "invalid_id")).toBe(true);
    expect((error as Error).message).toBe('expected an ID starting with "cus_"');
  });

  it.each(["", "cus_", "cus_123", "CUS_01h455vb4pex5vsknk084sn02q", "01h455vb4pex5vsknk084sn02q"])(
    "rejects the malformed value %j",
    (value) => {
      expect(() => parsePublicId("cus", value)).toThrow();
    },
  );

  it("isPublicId reports instead of throwing", () => {
    const { id } = newId("acct");
    expect(isPublicId("acct", id)).toBe(true);
    expect(isPublicId("je", id)).toBe(false);
  });
});
