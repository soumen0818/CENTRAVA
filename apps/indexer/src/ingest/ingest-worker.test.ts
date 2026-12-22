import type { PageToStore, StorePageResult, StreamKey, StreamRow } from "@centrava/db";
import { FakeChain, FakeChainSource, fakeTransferEvent } from "@centrava/stellar/testing";
import { describe, expect, it } from "vitest";
import { abortableSleep, createIngestWorker, type IngestStore, StaleStreamError } from "./ingest-worker.js";

const VAULT = "CBUXN53FQBBVWURDW7A6CS5ZM4664IHN3OLXMF2VEL2TSWGFQUMFJ23S";
const OTHER = "CDE3MVSNSRQ42J2MKPVKDK7U2N7BNLDGUB5CKHVPQNGDZDGLRW72QFLE";
const SENDER = "GB57QKWQUO753NJM5C2LBCAHOKMGFEYM2PRG6OILGNG6G63SQKS4OU6Y";
const XLM_LOCAL = "CDMLFMKMMD7MWZP3FKUBZPVHTUEDLSX4BYGYKH4GCESXYHS3IHQ4EIG4";

const STREAM = { id: "stream-1", network: "stellar:local", networkEpoch: 1, destinationGroup: 0 } as StreamRow;

const deposit = (ledger: number, tx = 1, to = VAULT) =>
  fakeTransferEvent({
    ledger,
    tx,
    contractId: XLM_LOCAL,
    from: SENDER,
    to,
    amount: 10n,
    routingId: 1001n,
    sep11Asset: "native",
  });

/**
 * An in-memory store with storePage's rules: events deduplicated by ID, cursor moved only from the
 * expected value, nothing accepted for a halted stream. `crash` injects a failure before or after
 * the commit of the next store.
 */
class MemoryStore implements IngestStore {
  events = new Map<string, string>(); // event ID → stream
  cursor: string | null = null;
  status = "running";
  watched: string[] = [VAULT];
  stores = 0;
  crash: "before_commit" | "after_commit" | null = null;

  async position() {
    return { cursor: this.cursor, status: this.status };
  }

  async storePage(stream: StreamKey, expected: string | null, page: PageToStore): Promise<StorePageResult> {
    this.stores++;
    if (this.crash === "before_commit") {
      this.crash = null;
      throw new Error("connection lost before COMMIT");
    }
    if (this.status !== "running") return { status: "not_running", streamStatus: this.status };
    if (this.cursor !== expected) return { status: "cursor_moved", cursor: this.cursor };
    let inserted = 0;
    for (const event of page.events) {
      if (!this.events.has(event.eventId)) {
        this.events.set(event.eventId, stream.id);
        inserted++;
      }
    }
    this.cursor = page.cursor;
    if (this.crash === "after_commit") {
      this.crash = null;
      throw new Error("connection lost after COMMIT");
    }
    return { status: "stored", inserted, duplicates: page.events.length - inserted };
  }

  async watchedDestinations() {
    return this.watched;
  }
}

/** Runs the worker until `done()` holds (then aborts it), or until it ends by itself. */
async function runUntil(
  worker: ReturnType<typeof createIngestWorker>,
  done: () => boolean,
  timeoutMs = 5_000,
): Promise<{ error: unknown }> {
  const controller = new AbortController();
  let error: unknown;
  let ended = false;
  const running = worker(STREAM, controller.signal).then(
    () => {
      ended = true;
    },
    (e: unknown) => {
      error = e;
      ended = true;
    },
  );
  const deadline = Date.now() + timeoutMs;
  while (!ended && !done()) {
    if (Date.now() > deadline) throw new Error("worker did not reach the expected state");
    await new Promise((resolve) => setTimeout(resolve, 2));
  }
  controller.abort();
  await running;
  return { error };
}

const quickSleep = { sleep: (ms: number, signal: AbortSignal) => abortableSleep(Math.min(ms, 5), signal) };

describe("ingest worker", () => {
  it("starts at the oldest retained ledger, catches up through several windows, and stores every event once", async () => {
    const chain = new FakeChain({ latestLedger: 35_000, oldestLedger: 5 });
    for (let ledger = 100; ledger < 35_000; ledger += 1_111) chain.addEvents(deposit(ledger));
    chain.addEvents(deposit(200, 1, OTHER)); // not watched
    const store = new MemoryStore();
    const source = new FakeChainSource(chain);
    const pages: { caughtUp: boolean; sleepsBefore: number }[] = [];
    let sleeps = 0;
    const worker = createIngestWorker({
      source,
      store,
      sleep: (_ms, signal) => {
        sleeps++;
        return abortableSleep(1, signal);
      },
      onPage: (p) => pages.push({ caughtUp: p.caughtUp, sleepsBefore: sleeps }),
    });
    await runUntil(worker, () => pages.some((p) => p.caughtUp));
    expect(store.events.size).toBe(32);
    expect(pages.map((p) => p.caughtUp)).toEqual([false, false, false, true]); // 10,000-ledger windows
    // No pause between windows while behind: catching up must not wait 2 s per window.
    expect(pages.map((p) => p.sleepsBefore)).toEqual([0, 0, 0, 0]);
    const first = chain.calls.find((c) => c.method === "getEvents")?.request;
    expect(first).toMatchObject({ startLedger: 5 });
  });

  it("resumes from the stored cursor and picks up new ledgers as they close", async () => {
    const chain = new FakeChain({ latestLedger: 1_000 });
    chain.addEvents(deposit(500));
    const store = new MemoryStore();
    const worker = createIngestWorker({ source: new FakeChainSource(chain), store, ...quickSleep });
    await runUntil(worker, () => store.events.size === 1);
    const cursorAfterFirstRun = store.cursor;
    chain.addEvents(deposit(1_003)).closeLedgers(5);
    await runUntil(worker, () => store.events.size === 2);
    const resumed = chain.calls.filter((c) => c.method === "getEvents").map((c) => c.request);
    expect(resumed.some((r) => r?.cursor === cursorAfterFirstRun)).toBe(true);
  });

  it("does not write while caught up with nothing new", async () => {
    const chain = new FakeChain({ latestLedger: 1_000 });
    const store = new MemoryStore();
    const worker = createIngestWorker({ source: new FakeChainSource(chain), store, ...quickSleep });
    await runUntil(worker, () => chain.calls.filter((c) => c.method === "getEvents").length >= 6);
    expect(store.stores).toBe(1); // the first empty window moved the cursor; the rest changed nothing
  });

  it("an RPC that resends events creates no duplicates", async () => {
    const chain = new FakeChain({ latestLedger: 1_000 });
    chain.addEvents(deposit(100), deposit(200), deposit(300));
    const store = new MemoryStore();
    const worker = createIngestWorker({ source: new FakeChainSource(chain), store, pageLimit: 2, ...quickSleep });
    chain.repeatPreviousEventsOnce();
    await runUntil(worker, () => store.events.size === 3);
    expect(store.events.size).toBe(3);
  });

  it("crash before COMMIT: the restarted worker fetches the page again and stores it exactly once", async () => {
    const chain = new FakeChain({ latestLedger: 1_000 });
    chain.addEvents(deposit(100), deposit(200));
    const store = new MemoryStore();
    store.crash = "before_commit";
    const worker = createIngestWorker({ source: new FakeChainSource(chain), store, ...quickSleep });
    const crashed = await runUntil(worker, () => false);
    expect(String(crashed.error)).toContain("before COMMIT");
    expect(store.events.size).toBe(0);
    expect(store.cursor).toBeNull();
    await runUntil(worker, () => store.events.size === 2); // the supervisor restarts it
    expect(store.events.size).toBe(2);
  });

  it("crash after COMMIT: the restart resumes from the stored cursor; nothing lost, nothing twice", async () => {
    const chain = new FakeChain({ latestLedger: 1_000 });
    chain.addEvents(deposit(100), deposit(200));
    const store = new MemoryStore();
    store.crash = "after_commit";
    const worker = createIngestWorker({ source: new FakeChainSource(chain), store, ...quickSleep });
    const crashed = await runUntil(worker, () => false);
    expect(String(crashed.error)).toContain("after COMMIT");
    expect(store.events.size).toBe(2);
    const committedCursor = store.cursor;
    chain.addEvents(deposit(1_001)).closeLedgers(2);
    await runUntil(worker, () => store.events.size === 3);
    const restartRequest = chain.calls.filter((c) => c.method === "getEvents").at(-1)?.request;
    expect(restartRequest?.startLedger).toBeUndefined();
    expect(store.events.size).toBe(3);
    expect(committedCursor).not.toBeNull();
  });

  it("never writes after the lease is lost during a fetch", async () => {
    const chain = new FakeChain({ latestLedger: 1_000 });
    chain.addEvents(deposit(100));
    const controller = new AbortController();
    const source = new FakeChainSource(chain);
    const slowSource = {
      network: source.network,
      health: () => source.health(),
      fetchEvents: async (request: Parameters<typeof source.fetchEvents>[0]) => {
        const page = await source.fetchEvents(request);
        controller.abort(); // the lease is lost while the answer is on its way
        return page;
      },
    };
    const store = new MemoryStore();
    await createIngestWorker({ source: slowSource, store, ...quickSleep })(STREAM, controller.signal);
    expect(store.stores).toBe(0);
  });

  it("stops with StaleStreamError when another instance moved the cursor, and quietly when halted", async () => {
    const chain = new FakeChain({ latestLedger: 1_000 });
    chain.addEvents(deposit(100));
    const stale = new MemoryStore();
    stale.storePage = async () => ({ status: "cursor_moved", cursor: "x" });
    const result = await runUntil(
      createIngestWorker({ source: new FakeChainSource(chain), store: stale, ...quickSleep }),
      () => false,
    );
    expect(result.error).toBeInstanceOf(StaleStreamError);

    const halted = new MemoryStore();
    halted.status = "halted_gap";
    const ended = await runUntil(
      createIngestWorker({ source: new FakeChainSource(chain), store: halted, ...quickSleep }),
      () => false,
    );
    expect(ended.error).toBeUndefined();
    expect(halted.stores).toBe(0);
  });

  it("waits without fetching while there is nothing to watch", async () => {
    const chain = new FakeChain({ latestLedger: 1_000 });
    const store = new MemoryStore();
    store.watched = [];
    let sleeps = 0;
    const worker = createIngestWorker({
      source: new FakeChainSource(chain),
      store,
      sleep: (_ms, signal) => {
        sleeps++;
        return abortableSleep(1, signal);
      },
    });
    await runUntil(worker, () => sleeps >= 3);
    expect(chain.calls.filter((c) => c.method === "getEvents")).toEqual([]);
  });

  it("refuses more than five destinations for one stream, and a source on another network", async () => {
    const chain = new FakeChain({ latestLedger: 1_000 });
    const store = new MemoryStore();
    store.watched = Array.from({ length: 6 }, () => VAULT);
    const tooMany = await runUntil(
      createIngestWorker({ source: new FakeChainSource(chain), store, ...quickSleep }),
      () => false,
    );
    expect(String(tooMany.error)).toContain("at most 5");
    const wrongNetwork = new FakeChainSource(chain, { network: "stellar:testnet" });
    const mismatch = await runUntil(
      createIngestWorker({ source: wrongNetwork, store: new MemoryStore(), ...quickSleep }),
      () => false,
    );
    expect(String(mismatch.error)).toContain("stellar:testnet");
  });

  it("source failures (after the source's own retries) end the worker for the supervisor to retry", async () => {
    const chain = new FakeChain({ latestLedger: 1_000 }).failNext("http_401");
    const result = await runUntil(
      createIngestWorker({ source: new FakeChainSource(chain), store: new MemoryStore(), ...quickSleep }),
      () => false,
    );
    expect(result.error).toMatchObject({ kind: "rejected" });
  });
});

describe("abortableSleep", () => {
  it("resolves early on abort", async () => {
    const controller = new AbortController();
    const started = Date.now();
    const sleeping = abortableSleep(10_000, controller.signal);
    controller.abort();
    await sleeping;
    expect(Date.now() - started).toBeLessThan(1_000);
  });
});
