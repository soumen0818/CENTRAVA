import { describe, expect, it } from "vitest";
import { addressKind, middleTruncate } from "./chain-id.js";

const CONTRACT = "CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC";

describe("chain identifiers", () => {
  it("truncates in the middle and leaves short values whole", () => {
    expect(middleTruncate(CONTRACT)).toBe("CDLZ…CYSC");
    expect(middleTruncate("abcdef0123456789", 6, 6)).toBe("abcdef…456789");
    expect(middleTruncate("ABCDEFGHI")).toBe("ABCDEFGHI");
  });

  it("labels addresses by their first letter", () => {
    expect(addressKind(CONTRACT)?.kind).toBe("contract");
    expect(addressKind("GABC")?.kind).toBe("account");
    expect(addressKind("MABC")?.kind).toBe("muxed");
    expect(addressKind("WABC")?.label).toBe("Deposit address (W…)");
    expect(addressKind("XABC")).toBeNull();
  });
});
