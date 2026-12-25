import { describe, expect, it } from "vitest";
import { CTEST_SAC, CTEST_SEP11, SENDER, VAULT } from "../../test/fixtures/synthetic-events.js";
import { destinationFilter } from "../chain/filters.js";
import type { EventPage } from "../chain/rpc-event-source.js";
import { decodeEvent } from "../events/decode-event.js";
import { FakeChain, FakeChainSource, fakeTransferEvent } from "./fake-chain.js";

const FILTERS = [destinationFilter(VAULT)];
const FAKE_TOKEN = "CDE3MVSNSRQ42J2MKPVKDK7U2N7BNLDGUB5CKHVPQNGDZDGLRW72QFLE";
const OTHER = "GB2RGSCJRKO2O67P4I73VGOTWYI2OIS25GQAZV3SAABUOSOUFSIMH2I7";

const deposit = (ledger: number, extra: Partial<Parameters<typeof fakeTransferEvent>[0]> = {}) =>
  fakeTransferEvent({
    ledger,
    contractId: CTEST_SAC,
    from: SENDER,
    to: VAULT,
    amount: 10n,
    routingId: 1001n,
    sep11Asset: CTEST_SEP11,
    ...extra,
  });

/** Fetches from `start` until caught up, like the ingest loop. */
async function drain(source: FakeChainSource, start: { startLedger: number } | { cursor: string }, limit = 1000) {
  const pages: EventPage[] = [];
  let page = await source.fetchEvents({ filters: FILTERS, limit, ...start });
  pages.push(page);
  while (!page.caughtUp || page.events.length === limit) {
    page = await source.fetchEvents({ filters: FILTERS, limit, cursor: page.cursor });
    pages.push(page);
  }
  return { pages, events: pages.flatMap((p) => p.events), last: page };
}

describe("FakeChain behaves like stellar-rpc", () => {
  it("reproduces the cursor a real RPC returned for an empty 10,000-ledger window (V43)", async () => {
    const chain = new FakeChain({ latestLedger: 17_633, oldestLedger: 7 });
    const answer = await chain._getEvents({
      filters: [{ type: "contract", topics: (FILTERS[0]?.topics ?? []).map((t) => [...t]) }],
      startLedger: 7,
      limit: 10,
    });
    expect(answer.cursor).toBe("0000042979737731071-4294967295");
    expect(answer.events).toEqual([]);
  });

  it("reproduces the recorded caught-up cursor and the recorded JSON-RPC errors", async () => {
    const chain = new FakeChain({ latestLedger: 17_658, oldestLedger: 7 });
    expect((await chain._getEvents({ filters: [], startLedger: 17_653, limit: 10 })).cursor).toBe(
      "0000075844827480063-4294967295",
    );
    await expect(chain._getEvents({ filters: [], startLedger: 1 })).rejects.toEqual({
      code: -32600,
      message: "startLedger must be within the ledger range: 7 - 17658",
    });
    await expect(chain._getEvents({ filters: [], cursor: "garbage" })).rejects.toMatchObject({
      code: -32602,
      data: "invalid event id garbage",
    });
    await expect(chain._getEvents({ filters: [], startLedger: 10, limit: 10_001 })).rejects.toMatchObject({
      code: -32602,
    });
  });

  it("returns the cursor unchanged when nothing new has closed, and moves on when ledgers close", async () => {
    const chain = new FakeChain({ latestLedger: 500 });
    const source = new FakeChainSource(chain);
    const first = await source.fetchEvents({ filters: FILTERS, limit: 10, startLedger: 490 });
    expect(first.caughtUp).toBe(true);
    const again = await source.fetchEvents({ filters: FILTERS, limit: 10, cursor: first.cursor });
    expect(again.cursor).toBe(first.cursor);
    chain.addEvents(deposit(503)).closeLedgers(5);
    const after = await source.fetchEvents({ filters: FILTERS, limit: 10, cursor: first.cursor });
    expect(after.events.map((e) => e.ledger)).toEqual([503]);
    expect(after.nextLedger).toBe(506);
  });
});

describe("reliability scenarios", () => {
  it("long history: every event exactly once and in order, through 10,000-ledger windows", async () => {
    const chain = new FakeChain({ latestLedger: 35_000 });
    for (let ledger = 10; ledger < 35_000; ledger += 997) chain.addEvents(deposit(ledger));
    const { events, pages } = await drain(new FakeChainSource(chain), { startLedger: 1 });
    const ids = events.map((e) => e.eventId);
    expect(ids).toHaveLength(36);
    expect([...ids].sort()).toEqual(ids);
    expect(new Set(ids).size).toBe(ids.length);
    // Partial pages that are not caught up: the window ended before the tip, so the loop goes on.
    expect(pages.map((p) => p.caughtUp)).toEqual([false, false, false, true]);
    expect(pages.map((p) => p.nextLedger)).toEqual([10_001, 20_001, 30_001, 35_001]);
  });

  it("full pages: a busy ledger is split across pages by event-ID cursors, nothing lost", async () => {
    const chain = new FakeChain({ latestLedger: 100 });
    for (let tx = 1; tx <= 7; tx++) chain.addEvents(deposit(50, { tx }));
    const { events, pages } = await drain(new FakeChainSource(chain), { startLedger: 1 }, 3);
    expect(events).toHaveLength(7);
    expect(new Set(events.map((e) => e.eventId)).size).toBe(7);
    expect(pages[0]?.cursor).toBe(pages[0]?.events[2]?.eventId); // a full page ends at its last event
    expect(pages[0]?.nextLedger).toBe(50); // ledger 50 may have more
  });

  it("retention gap: the cursor falls out of the window → retention_gap, never skipped or retried", async () => {
    const chain = new FakeChain({ latestLedger: 1_000, oldestLedger: 1 });
    const source = new FakeChainSource(chain);
    const page = await source.fetchEvents({ filters: FILTERS, limit: 10, startLedger: 50 });
    chain.closeLedgers(200).pruneBefore(1_100);
    const calls = chain.calls.length;
    await expect(source.fetchEvents({ filters: FILTERS, limit: 10, cursor: page.cursor })).rejects.toMatchObject({
      kind: "retention_gap",
      retryable: false,
      details: { requestedLedger: 1_001, oldestLedger: 1_100 },
    });
    expect(chain.calls.length - calls).toBe(1);
    const health = await source.health();
    expect(page.nextLedger).toBeLessThan(health.oldestLedger); // what the indexer checks before fetching
  });

  it("retention moving on its own as ledgers close", async () => {
    const chain = new FakeChain({ latestLedger: 200, retentionLedgers: 100 });
    expect(chain.oldestLedger).toBe(101);
    chain.closeLedgers(50);
    expect(chain.oldestLedger).toBe(151);
  });

  it("testnet reset: the network starts again below our cursor", async () => {
    const chain = new FakeChain({ latestLedger: 5_000 });
    const source = new FakeChainSource(chain, { retry: { maxAttempts: 2 } });
    const page = await source.fetchEvents({ filters: FILTERS, limit: 10, startLedger: 4_900 });
    chain.resetNetwork(20);
    const health = await source.health();
    expect(health.latestLedger).toBeLessThan(page.nextLedger - 1); // the indexer's reset signal (P4-T03)
    await expect(source.fetchEvents({ filters: FILTERS, limit: 10, cursor: page.cursor })).rejects.toMatchObject({
      kind: "ahead_of_node",
    });
  });

  it("transient failures are retried until the RPC answers", async () => {
    const chain = new FakeChain({ latestLedger: 100 }).addEvents(deposit(50));
    chain.failNext("timeout", "http_503", "rpc_internal_error", "connection_refused");
    const page = await new FakeChainSource(chain).fetchEvents({ filters: FILTERS, limit: 10, startLedger: 1 });
    expect(page.events).toHaveLength(1);
    expect(chain.calls).toHaveLength(5);
  });

  it("gives up after the retry budget, and does not retry a rejection", async () => {
    const chain = new FakeChain().failNext("timeout", "timeout", "timeout");
    await expect(new FakeChainSource(chain, { retry: { maxAttempts: 3 } }).health()).rejects.toMatchObject({
      kind: "unavailable",
    });
    const rejected = new FakeChain().failNext("http_401");
    await expect(new FakeChainSource(rejected).health()).rejects.toMatchObject({ kind: "rejected" });
    expect(rejected.calls).toHaveLength(1);
  });

  it("an outage: every call fails until it is over, and the ledgers closed meanwhile are all there", async () => {
    const chain = new FakeChain({ latestLedger: 100 }).goDown("connection_refused");
    const source = new FakeChainSource(chain, { retry: { maxAttempts: 2 } });
    await expect(source.health()).rejects.toMatchObject({ kind: "unavailable" });
    chain.closeLedgers(5).addEvents(deposit(103));
    await expect(source.health()).rejects.toMatchObject({ kind: "unavailable" });
    expect(chain.calls).toHaveLength(4);
    chain.goDown(null);
    expect((await source.health()).latestLedger).toBe(105);
  });

  it("honours Retry-After from an HTTP 429", async () => {
    const sleeps: number[] = [];
    const chain = new FakeChain().failNext("http_429");
    await new FakeChainSource(chain, {
      retry: { sleep: async (ms) => void sleeps.push(ms), random: () => 0 },
    }).health();
    expect(sleeps).toEqual([1_000]);
  });

  it("latency: every call waits the configured delay", async () => {
    const waits: number[] = [];
    const chain = new FakeChain({ delayMs: 250, sleep: async (ms) => void waits.push(ms) });
    const source = new FakeChainSource(chain);
    await source.health();
    await source.fetchEvents({ filters: FILTERS, limit: 10, startLedger: 1 });
    expect(waits).toEqual([250, 250]);
  });

  it("a lagging node: our cursor is ahead of it → ahead_of_node, retried", async () => {
    const chain = new FakeChain({ latestLedger: 1_000 });
    const source = new FakeChainSource(chain, { retry: { maxAttempts: 3 } });
    const page = await source.fetchEvents({ filters: FILTERS, limit: 10, startLedger: 990 });
    chain.lagBy(50);
    await expect(source.fetchEvents({ filters: FILTERS, limit: 10, cursor: page.cursor })).rejects.toMatchObject({
      kind: "ahead_of_node",
      retryable: true,
    });
    expect(chain.calls.filter((c) => c.method === "getEvents")).toHaveLength(4);
    chain.lagBy(0);
    await expect(source.fetchEvents({ filters: FILTERS, limit: 10, cursor: page.cursor })).resolves.toMatchObject({
      caughtUp: true,
    });
  });

  it("an RPC that repeats earlier events: dropped and counted, never delivered twice", async () => {
    const chain = new FakeChain({ latestLedger: 100 }).addEvents(deposit(10), deposit(20), deposit(30));
    const source = new FakeChainSource(chain);
    const first = await source.fetchEvents({ filters: FILTERS, limit: 2, startLedger: 1 });
    chain.repeatPreviousEventsOnce();
    const second = await source.fetchEvents({ filters: FILTERS, limit: 2, cursor: first.cursor });
    expect(second.events.map((e) => e.ledger)).toEqual([30]);
    expect(second.duplicatesDropped).toBe(2);
    expect(chain.calls.filter((c) => c.method === "getEvents")).toHaveLength(2); // accepted, not retried
  });

  it("a node that silently leaves events out: invisible to the source (reconciliation's job)", async () => {
    const hidden = deposit(20);
    const chain = new FakeChain({ latestLedger: 100 })
      .addEvents(deposit(10), hidden, deposit(30))
      .hideEvents(hidden.eventId);
    const { events } = await drain(new FakeChainSource(chain), { startLedger: 1 });
    expect(events.map((e) => e.ledger)).toEqual([10, 30]);
  });

  it("sees events from contracts that are not allow-listed, and only the watched destination's", async () => {
    const chain = new FakeChain({ latestLedger: 100 }).addEvents(
      deposit(10, { contractId: FAKE_TOKEN }),
      deposit(11, { to: OTHER }),
      deposit(12, { from: VAULT, to: SENDER }),
    );
    const { events } = await drain(new FakeChainSource(chain), { startLedger: 1 });
    expect(events.map((e) => [e.ledger, e.contractId])).toEqual([
      [10, FAKE_TOKEN],
      [12, CTEST_SAC],
    ]);
  });
});

describe("fakeTransferEvent", () => {
  it("builds events the decoder reads back exactly", () => {
    const event = fakeTransferEvent({
      ledger: 77,
      tx: 3,
      op: 1,
      index: 2,
      contractId: CTEST_SAC,
      from: SENDER,
      to: VAULT,
      amount: 5n,
      routingId: 2n ** 63n - 1n,
      sep11Asset: CTEST_SEP11,
    });
    expect(decodeEvent(event)).toMatchObject({
      status: "ok",
      event: {
        kind: "transfer",
        ledger: 77,
        operationIndex: 1,
        eventIndex: 2,
        from: SENDER,
        to: VAULT,
        amount: 5n,
        routing: { kind: "u64", value: 2n ** 63n - 1n },
        sep11Asset: CTEST_SEP11,
      },
    });
    expect(
      decodeEvent(fakeTransferEvent({ ledger: 5, contractId: CTEST_SAC, from: SENDER, to: VAULT, amount: 1n })),
    ).toMatchObject({
      event: { routing: { kind: "none" }, sep11Asset: null },
    });
  });

  it("refuses two events with the same ID", () => {
    expect(() => new FakeChain().addEvents(deposit(10), deposit(10))).toThrow(/duplicate/);
  });
});
