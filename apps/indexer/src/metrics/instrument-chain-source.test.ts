import type { ChainSource } from "@centrava/stellar";
import { describe, expect, it, vi } from "vitest";
import { instrumentChainSource } from "./instrument-chain-source.js";

describe("instrumentChainSource", () => {
  it("times each call by method and outcome, and passes results and errors through", async () => {
    const failure = new Error("rpc down");
    const source: ChainSource = {
      network: "stellar:local",
      health: async () => ({ latestLedger: 10, oldestLedger: 1, rpc: "http://rpc" }),
      fetchEvents: async () => {
        throw failure;
      },
    };
    const observe = vi.fn();
    const timed = instrumentChainSource(source, observe);

    expect(timed.network).toBe("stellar:local");
    await expect(timed.health()).resolves.toEqual({ latestLedger: 10, oldestLedger: 1, rpc: "http://rpc" });
    await expect(timed.fetchEvents({ filters: [], limit: 1, startLedger: 1 })).rejects.toBe(failure);
    expect(observe.mock.calls).toEqual([
      ["getHealth", expect.any(Number), "ok"],
      ["getEvents", expect.any(Number), "error"],
    ]);
    for (const [, seconds] of observe.mock.calls) expect(seconds).toBeGreaterThanOrEqual(0);
  });
});
