import { readFileSync } from "node:fs";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { CTEST_SAC, SENDER, VAULT } from "../../test/fixtures/synthetic-events.js";
import { type RpcRawEvent, rawChainEventFromRpc } from "../events/decode-event.js";
import type { RawChainEvent } from "../events/decoded-event.js";
import { compareCursors, endOfLedgerCursor, isCursor, parseCursor } from "./cursor.js";
import { ChainSourceError, classifyRpcError } from "./errors.js";
import { addressTopic, destinationFilter, eventMatchesFilter, filterProblem, groupDestinations } from "./filters.js";
import { backoffDelay, withRetry } from "./retry.js";

const recorded = (name: string) =>
  JSON.parse(readFileSync(new URL(`../../test/fixtures/rpc/${name}`, import.meta.url), "utf8")) as {
    request: { filters: { topics: string[][] }[] };
    response: { events: RpcRawEvent[] };
  };
const V43 = JSON.parse(
  readFileSync(new URL("../../test/fixtures/rpc/rpc-behaviour-v43.json", import.meta.url), "utf8"),
) as Record<string, { error?: { code: number; message: string; data?: string }; cursor?: string }>;

describe("cursors", () => {
  it("reads end-of-ledger markers recorded from real RPCs (V43)", () => {
    expect(parseCursor("0000042979737731071-4294967295")).toEqual({
      ledger: 10006,
      ledgerComplete: true,
      nextLedger: 10007,
    });
    expect(parseCursor("0000075844827480063-4294967295")).toEqual({
      ledger: 17658,
      ledgerComplete: true,
      nextLedger: 17659,
    });
    expect(parseCursor(V43["testnet_empty_window"]?.cursor ?? "")).toMatchObject({
      ledger: 6274248,
      nextLedger: 6274249,
    });
  });

  it("reads an event ID cursor (full page): the same ledger may have more events", () => {
    expect(parseCursor("0026918213606494208-0000000000")).toEqual({
      ledger: 6267385,
      ledgerComplete: false,
      nextLedger: 6267385,
    });
  });

  it("builds end-of-ledger markers that parse back", () => {
    fc.assert(
      fc.property(fc.integer({ min: 1, max: 0x7fff_ffff }), (ledger) => {
        const cursor = endOfLedgerCursor(ledger);
        expect(isCursor(cursor)).toBe(true);
        expect(parseCursor(cursor)).toEqual({ ledger, ledgerComplete: true, nextLedger: ledger + 1 });
      }),
    );
    expect(endOfLedgerCursor(10006)).toBe("0000042979737731071-4294967295");
    expect(endOfLedgerCursor(0x7fff_ffff)).toBe("9223372036854775807-4294967295"); // the largest TOID
    expect(() => endOfLedgerCursor(0)).toThrow(RangeError);
    expect(() => endOfLedgerCursor(0x8000_0000)).toThrow(RangeError);
  });

  it("refuses malformed cursors", () => {
    for (const bad of [
      "",
      "garbage",
      "26918213606494208-0",
      "0026918213606494208-00000000001",
      "0000000000000000000-0000000000",
    ]) {
      expect(parseCursor(bad)).toBeNull();
    }
    expect(parseCursor("0026918213606494208-9999999999")).toBeNull(); // index beyond u32
  });

  it("orders cursors in chain order", () => {
    const a = "0026918213606494208-0000000000";
    const b = "0026918213606494208-0000000001";
    expect(compareCursors(a, b)).toBe(-1);
    expect(compareCursors(b, a)).toBe(1);
    expect(compareCursors(a, a)).toBe(0);
    expect(compareCursors(b, endOfLedgerCursor(6267385))).toBe(-1);
  });
});

describe("destination filters", () => {
  const t07 = recorded("p0-t07-getEvents.json");
  const events = t07.response.events.map(rawChainEventFromRpc);

  it("uses the same topic encoding as the filters P0 sent to testnet", () => {
    const filter = destinationFilter(VAULT);
    const recordedTopics = t07.request.filters.flatMap((f) => f.topics);
    for (const pattern of recordedTopics) expect(filter.topics).toContainEqual(pattern);
  });

  it("encodes an address topic exactly as it is stored with a real event", () => {
    // Every recorded event names the vault in a topic; its stored XDR is the same string.
    expect(events.length).toBeGreaterThan(0);
    for (const event of events) expect(event.topicsXdr).toContain(addressTopic(VAULT));
    expect(() => addressTopic(`W${VAULT.slice(1)}`)).toThrow(/base address/);
  });

  it("has five patterns and fits the RPC limits", () => {
    const filter = destinationFilter(VAULT);
    expect(filter.topics).toHaveLength(5);
    expect(filter.contractIds).toBeUndefined(); // events of every contract, allow-listed or not
    expect(filterProblem([filter, filter, filter, filter, filter])).toBeNull();
  });

  it("matches every recorded movement of the vault, including the fake token's", () => {
    const filter = destinationFilter(VAULT);
    expect(events.every((e) => eventMatchesFilter(e, filter))).toBe(true);
    expect(events.some((e) => e.contractId === "CDE3MVSNSRQ42J2MKPVKDK7U2N7BNLDGUB5CKHVPQNGDZDGLRW72QFLE")).toBe(true);
  });

  it("does not match movements of other addresses", () => {
    const other = destinationFilter("GB2RGSCJRKO2O67P4I73VGOTWYI2OIS25GQAZV3SAABUOSOUFSIMH2I7");
    expect(events.filter((e) => eventMatchesFilter(e, other))).toEqual([]);
  });

  it("refuses muxed or malformed destinations", () => {
    for (const bad of ["WBUXN53FQBBVWURDW7A6CS5ZM4664IHN3OLXMF2VEL2TSWGFQUMFIAAAAAAAAAAD5GO4A", "", "C123"]) {
      expect(() => destinationFilter(bad)).toThrow();
    }
  });

  it("groups destinations five per request, without duplicates", () => {
    const many = Array.from({ length: 12 }, (_, i) => `D${String(i).padStart(2, "0")}`);
    const groups = groupDestinations([...many, "D03"]);
    expect(groups.map((g) => g.length)).toEqual([5, 5, 2]);
    expect(groups.flat()).toEqual([...many].sort());
    expect(() => groupDestinations(many, 6)).toThrow(RangeError);
  });

  it("reports filters that break the RPC limits", () => {
    const f = destinationFilter(VAULT);
    expect(filterProblem([])).toMatch(/at least one/);
    expect(filterProblem([f, f, f, f, f, f])).toMatch(/at most 5 filters/);
    expect(filterProblem([{ topics: [...(f.topics ?? []), ["*"]] }])).toMatch(/topic patterns/);
    expect(filterProblem([{ topics: [["*", "*", "*", "*", "*"]] }])).toMatch(/segments/);
    expect(filterProblem([{ topics: [["**", "*"]] }])).toMatch(/last segment/);
    expect(filterProblem([{ contractIds: ["a", "b", "c", "d", "e", "f"] }])).toMatch(/contract IDs/);
  });

  it("follows the RPC's matching rules for *, ** and length", () => {
    const event = { type: "contract", contractId: CTEST_SAC, topicsXdr: ["A", "B", "C"] } as unknown as RawChainEvent;
    const matches = (topics: string[][], extra = {}) => eventMatchesFilter(event, { topics, ...extra });
    expect(matches([["A", "*", "C"]])).toBe(true);
    expect(matches([["A", "**"]])).toBe(true);
    expect(matches([["A", "B", "C", "**"]])).toBe(true); // ** matches nothing too
    expect(matches([["A", "*"]])).toBe(false); // exact length without **
    expect(matches([["A", "*", "C", "*"]])).toBe(false);
    expect(matches([["X", "**"]])).toBe(false);
    expect(matches([["A", "**"]], { contractIds: [CTEST_SAC] })).toBe(true);
    expect(matches([["A", "**"]], { contractIds: [SENDER] })).toBe(false);
    expect(matches([["A", "**"]], { type: "system" })).toBe(false);
    expect(eventMatchesFilter(event, {})).toBe(true);
  });
});

describe("classifyRpcError", () => {
  const rpc = "https://rpc.example";

  it("tells a retention gap (too old) from a lagging node (too new), using recorded errors", () => {
    const tooOld = classifyRpcError(V43["error_start_before_oldest"]?.error, { rpc, requestedLedger: 1 });
    expect(tooOld).toMatchObject({
      kind: "retention_gap",
      retryable: false,
      details: { rpc, requestedLedger: 1, oldestLedger: 7, latestLedger: 17620 },
    });
    const tooNew = classifyRpcError(V43["error_start_after_latest"]?.error, { rpc, requestedLedger: 99_999_999 });
    expect(tooNew).toMatchObject({ kind: "ahead_of_node", retryable: true });
    const oldCursor = classifyRpcError(V43["error_cursor_before_oldest"]?.error, { rpc, requestedLedger: 1 });
    expect(oldCursor.kind).toBe("retention_gap");
  });

  it("treats a range error without a known requested ledger as a gap (never skip)", () => {
    expect(classifyRpcError(V43["error_start_before_oldest"]?.error, { rpc }).kind).toBe("retention_gap");
  });

  it("marks refused requests as bugs, not to be retried", () => {
    for (const name of ["error_bad_cursor", "error_limit", "error_filters"]) {
      expect(classifyRpcError(V43[name]?.error, { rpc })).toMatchObject({ kind: "invalid_request", retryable: false });
    }
  });

  it("retries server-side errors, timeouts and refused connections", () => {
    expect(classifyRpcError({ code: -32603, message: "internal error" }, { rpc }).kind).toBe("unavailable");
    expect(classifyRpcError({ code: -32001, message: "busy" }, { rpc }).kind).toBe("unavailable");
    expect(classifyRpcError(new Error("timeout of 10000ms exceeded"), { rpc }).kind).toBe("unavailable");
    expect(classifyRpcError(new TypeError("fetch failed"), { rpc }).kind).toBe("unavailable");
    expect(classifyRpcError("weird", { rpc }).kind).toBe("unavailable");
  });

  it("reads HTTP status and Retry-After, and never keeps the request (it holds the full URL)", () => {
    const http = (status: number, headers: Record<string, string> = {}) =>
      Object.assign(new Error(`Request failed with status code ${status}`), {
        response: { status, headers: new Headers(headers), config: { url: "https://rpc.example/key/SECRET123" } },
      });
    expect(classifyRpcError(http(429, { "retry-after": "3" }), { rpc })).toMatchObject({
      kind: "unavailable",
      details: { retryAfterMs: 3000 },
    });
    expect(classifyRpcError(http(503, { "retry-after": "999" }), { rpc }).details.retryAfterMs).toBe(30_000);
    expect(classifyRpcError(http(502), { rpc }).kind).toBe("unavailable");
    expect(classifyRpcError(http(401), { rpc })).toMatchObject({ kind: "rejected", retryable: false });
    expect(classifyRpcError(http(404), { rpc }).kind).toBe("rejected");
    const error = classifyRpcError(http(500), { rpc });
    expect(`${error.message} ${JSON.stringify(error.details)} ${String(error.stack)}`).not.toContain("SECRET123");
    expect(error.cause).toBeUndefined();
  });

  it("passes a ChainSourceError through unchanged", () => {
    const original = new ChainSourceError("rejected", "x");
    expect(classifyRpcError(original, { rpc })).toBe(original);
  });
});

describe("retry", () => {
  const unavailable = () => new ChainSourceError("unavailable", "down");

  it("grows the delay ceiling exponentially with full jitter, capped", () => {
    const options = { baseDelayMs: 100, maxDelayMs: 1_000 };
    expect([1, 2, 3, 4, 5].map((r) => backoffDelay(r, { ...options, random: () => 0.999999 }))).toEqual([
      99, 199, 399, 799, 999,
    ]);
    expect(backoffDelay(3, { ...options, random: () => 0 })).toBe(0);
    expect(backoffDelay(60, { ...options, random: () => 0.5 })).toBe(500);
    expect(backoffDelay(1, { ...options, random: () => 0, retryAfterMs: 700 })).toBe(700);
    expect(backoffDelay(1, { ...options, random: () => 0, retryAfterMs: 5_000 })).toBe(1_000);
  });

  it("retries retryable errors until it succeeds, sleeping between tries", async () => {
    const sleeps: number[] = [];
    let calls = 0;
    const result = await withRetry(
      async () => {
        calls++;
        if (calls < 3) throw unavailable();
        return "ok";
      },
      { sleep: async (ms) => void sleeps.push(ms), random: () => 0.5, baseDelayMs: 100 },
    );
    expect(result).toBe("ok");
    expect(calls).toBe(3);
    expect(sleeps).toEqual([50, 100]);
  });

  it("stops after maxAttempts and throws the last error", async () => {
    let calls = 0;
    const op = async () => {
      calls++;
      throw unavailable();
    };
    await expect(withRetry(op, { maxAttempts: 4, sleep: async () => undefined })).rejects.toMatchObject({
      kind: "unavailable",
    });
    expect(calls).toBe(4);
  });

  it("never retries fatal errors or foreign exceptions", async () => {
    for (const error of [
      new ChainSourceError("retention_gap", "gap"),
      new ChainSourceError("rejected", "401"),
      new Error("bug"),
    ]) {
      let calls = 0;
      await expect(
        withRetry(
          async () => {
            calls++;
            throw error;
          },
          { sleep: async () => undefined },
        ),
      ).rejects.toBe(error);
      expect(calls).toBe(1);
    }
  });

  it("waits at least as long as Retry-After asks", async () => {
    const sleeps: number[] = [];
    let calls = 0;
    await withRetry(
      async () => {
        if (calls++ === 0) throw new ChainSourceError("unavailable", "429", { retryAfterMs: 1_500 });
        return 1;
      },
      { sleep: async (ms) => void sleeps.push(ms), random: () => 0 },
    );
    expect(sleeps).toEqual([1_500]);
  });

  it("refuses nonsensical options", async () => {
    await expect(withRetry(async () => 1, { maxAttempts: 0 })).rejects.toThrow(RangeError);
    await expect(withRetry(async () => 1, { baseDelayMs: 10, maxDelayMs: 5 })).rejects.toThrow(RangeError);
  });
});
