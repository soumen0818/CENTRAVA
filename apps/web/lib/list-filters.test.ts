import { describe, expect, it } from "vitest";
import { filterSearch, readCursor, readFilters, toApiFilters } from "./list-filters.js";

const ID = "0".repeat(26);

describe("list filters in the URL", () => {
  it("keeps valid filters and names the ones that make no sense", () => {
    const params = new URLSearchParams({
      status: "credited",
      customer: `cus_${ID}`,
      destination: "dst_nope",
      from: "2026-02-30",
      ledger_to: "99999999999",
      asset: "",
      other: "x",
    });
    expect(readFilters(params, ["status", "customer", "destination", "from", "ledger_to", "asset"])).toEqual({
      values: { status: "credited", customer: `cus_${ID}` },
      invalid: ["destination", "from", "ledger_to"],
    });
  });

  it("turns inclusive days (UTC) and ledgers into the API's half-open ranges", () => {
    expect(toApiFilters({ from: "2026-12-31", to: "2026-12-31", ledger_from: "10", ledger_to: "20" })).toEqual({
      "created[gte]": "2026-12-31T00:00:00.000Z",
      "created[lt]": "2027-01-01T00:00:00.000Z",
      "ledger[gte]": "10",
      "ledger[lt]": "21",
    });
    expect(toApiFilters({ status: "unmatched" })).toEqual({ status: "unmatched" });
    expect(toApiFilters({ delivery_status: "dead" })).toEqual({ status: "dead" });
  });

  it("knows event types, and nothing an object merely inherits", () => {
    const read = (type: string) => readFilters(new URLSearchParams({ type }), ["type"]);
    expect(read("deposit.credited").values).toEqual({ type: "deposit.credited" });
    expect(read("toString").invalid).toEqual(["type"]);
  });

  it("reads the exception and reconciliation filters", () => {
    const params = new URLSearchParams({
      exception_status: "any",
      exception_type: "constructor",
      severity: "critical",
      run_status: "credited",
      exception: `exc_${ID}`,
    });
    expect(readFilters(params, ["exception_status", "exception_type", "severity", "run_status", "exception"])).toEqual({
      values: { exception_status: "any", severity: "critical", exception: `exc_${ID}` },
      invalid: ["exception_type", "run_status"],
    });
  });

  it("writes only what is set", () => {
    expect(filterSearch({ status: "credited", customer: undefined, asset: "" })).toBe("?status=credited");
    expect(filterSearch({})).toBe("");
  });

  it("accepts a cursor of the right list only", () => {
    const params = new URLSearchParams({ starting_after: `dep_${ID}` });
    expect(readCursor(params, "dep")).toBe(`dep_${ID}`);
    expect(readCursor(params, "out")).toBeUndefined();
  });
});
