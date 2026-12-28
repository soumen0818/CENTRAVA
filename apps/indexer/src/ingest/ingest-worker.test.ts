import type {
  CatchUpResult,
  HaltRequest,
  HaltResult,
  PageEvent,
  PageToStore,
  StorePageResult,
  StreamKey,
  StreamRow,
  StreamWatch,
} from "@centrava/db";
import { endOfLedgerCursor } from "@centrava/stellar";
import { FakeChain, FakeChainSource, fakeTransferEvent } from "@centrava/stellar/testing";
import { describe, expect, it } from "vitest";
import {
  abortableSleep,
  createIngestWorker,
  type HaltReport,
  type IngestStore,
  StaleStreamError,
} from "./ingest-worker.js";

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
  events = new Map<string, PageEvent>(); // event ID → event
  halts: HaltRequest[] = [];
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
      if (!this.events.has(event.eventId) && stream.id === STREAM.id) {
        this.events.set(event.eventId, event);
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

  /** Catch-up state per address; an address without one is an old, caught-up watch. */
  watchState = new Map<string, { from: number | null; status: "catching_up" | "watching" }>();
  catchUps: { to: string | null; ids: string[] }[] = [];

  /** A destination newly assigned to this stream, still to be caught up from `from`. */
  addWatch(address: string, from: number | null): void {
    this.watched.push(address);
    this.watchState.set(address, { from, status: "catching_up" });
  }

  async watches(): Promise<StreamWatch[]> {
    return this.watched.map((address, i) => ({
      id: `w-${i}-${address}`,
      destinationId: `d-${i}`,
      address,
      watchFromLedger: this.watchState.get(address)?.from ?? null,
      status: this.watchState.get(address)?.status ?? "watching",
    }));
  }

  /** Same rules as applyCatchUp: only a running stream still at the expected cursor. */
  async applyCatchUp(
    _stream: StreamKey,
    expected: string | null,
    to: { cursor: string | null; cursorLedger: number | null },
    ids: readonly string[],
  ): Promise<CatchUpResult> {
    if (this.status !== "running") return { status: "not_running" };
    if (this.cursor !== expected) return { status: "cursor_moved", cursor: this.cursor };
    this.cursor = to.cursor;
    this.catchUps.push({ to: to.cursor, ids: [...ids] });
    for (const id of ids) {
      const address = id.slice(id.indexOf("-", 2) + 1);
      const state = this.watchState.get(address);
      if (state !== undefined) state.status = "watching";
    }
    return { status: "applied" };
  }

  /** Same rule as haltStream: only a running stream still at the expected cursor is halted. */
  async halt(_stream: StreamKey, expected: string | null, request: HaltRequest): Promise<HaltResult> {
    if (this.status !== "running" || this.cursor !== expected) return { halted: false };
    this.status = request.reason;
    this.halts.push(request);
    return { halted: true, exceptionId: `exc-${this.halts.length}`, newException: true };
  }

  async latestEvent() {
    const last = [...this.events.values()].sort((a, b) => (a.eventId < b.eventId ? -1 : 1)).at(-1);
    if (last === undefined) return null;
    return {
      eventId: last.eventId,
      ledger: last.ledger,
      txHash: last.txHash,
      contractId: last.contractId,
      eventType: last.type as "contract" | "system",
      topicsXdr: last.topicsXdr,
    };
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

describe("gaps and resets: halt, never skip (P4-T03)", () => {
  /** A store that has already read the chain up to its tip, as a previous run would leave it. */
  async function caughtUp(chain: FakeChain): Promise<MemoryStore> {
    const store = new MemoryStore();
    const pages: boolean[] = [];
    const worker = createIngestWorker({
      source: new FakeChainSource(chain),
      store,
      ...quickSleep,
      onPage: (p) => pages.push(p.caughtUp),
    });
    await runUntil(worker, () => pages.includes(true));
    return store;
  }

  it("retention gap: halts with the missing ledgers, moves nothing, stores nothing more", async () => {
    const chain = new FakeChain({ latestLedger: 1_000 }).addEvents(deposit(500));
    const store = await caughtUp(chain);
    const cursorBefore = store.cursor;
    chain.addEvents(deposit(1_200)).closeLedgers(500).pruneBefore(1_400); // the indexer was down too long
    const halts: HaltReport[] = [];
    const result = await runUntil(
      createIngestWorker({ source: new FakeChainSource(chain), store, ...quickSleep, onHalt: (h) => halts.push(h) }),
      () => false,
    );
    expect(result.error).toBeUndefined(); // the worker ends; the supervisor skips halted streams
    expect(store.status).toBe("halted_gap");
    expect(store.halts[0]?.details).toMatchObject({ neededLedger: 1_001, oldestLedger: 1_400, latestLedger: 1_500 });
    expect(store.halts[0]?.title).toContain("1001–1399");
    expect(store.cursor).toBe(cursorBefore);
    expect(store.events.size).toBe(1); // the event at 1,200 was not skipped over: it waits for an operator
    expect(halts).toEqual([expect.objectContaining({ reason: "halted_gap", halted: true })]);
  });

  it("reset while running: the network falls far behind the cursor → halted_reset", async () => {
    const chain = new FakeChain({ latestLedger: 5_000 }).addEvents(deposit(4_000));
    const store = new MemoryStore();
    const pages: boolean[] = [];
    const worker = createIngestWorker({
      source: new FakeChainSource(chain),
      store,
      ...quickSleep,
      onPage: (p) => {
        pages.push(p.caughtUp);
        if (p.caughtUp) chain.resetNetwork(20); // testnet resets while the worker is running
      },
    });
    await runUntil(worker, () => store.status !== "running");
    expect(store.status).toBe("halted_reset");
    expect(store.halts[0]?.details).toMatchObject({ requestedLedger: 5_001, latestLedger: 20 });
  });

  it("a node a little behind is lag, not a reset: the worker fails and is retried, the stream keeps running", async () => {
    const chain = new FakeChain({ latestLedger: 2_000 });
    const store = await caughtUp(chain);
    chain.lagBy(50);
    const result = await runUntil(
      createIngestWorker({ source: new FakeChainSource(chain), store, ...quickSleep }),
      () => false,
    );
    expect(result.error).toMatchObject({ kind: "ahead_of_node" });
    expect(store.status).toBe("running");
    expect(store.halts).toEqual([]);
  });

  it("reset while down: the new chain grew past the cursor, the stored event has another transaction → halted_reset", async () => {
    const chain = new FakeChain({ latestLedger: 1_000 }).addEvents(deposit(100), deposit(200));
    const store = await caughtUp(chain);
    chain.resetNetwork(10);
    // The new chain has an event with the same position but another transaction, and is past the old cursor.
    chain.addEvents({ ...deposit(200), txHash: "ab".repeat(32) }, deposit(1_005)).closeLedgers(1_000);
    await runUntil(createIngestWorker({ source: new FakeChainSource(chain), store, ...quickSleep }), () => false);
    expect(store.status).toBe("halted_reset");
    expect(store.halts[0]?.details).toMatchObject({ storedTxHash: deposit(200).txHash, foundTxHash: "ab".repeat(32) });
    expect(store.events.size).toBe(2); // nothing from the new chain was mixed in
  });

  it("reset while down, and the stored event is simply gone → halted_reset", async () => {
    const chain = new FakeChain({ latestLedger: 1_000 }).addEvents(deposit(300));
    const store = await caughtUp(chain);
    chain.resetNetwork(10).closeLedgers(2_000);
    await runUntil(createIngestWorker({ source: new FakeChainSource(chain), store, ...quickSleep }), () => false);
    expect(store.status).toBe("halted_reset");
    expect(store.halts[0]?.details).toMatchObject({ foundTxHash: null, ledger: 300 });
  });

  it("a normal restart on the same chain passes the check and carries on", async () => {
    const chain = new FakeChain({ latestLedger: 1_000 }).addEvents(deposit(300));
    const store = await caughtUp(chain);
    chain.addEvents(deposit(1_002)).closeLedgers(3);
    await runUntil(
      createIngestWorker({ source: new FakeChainSource(chain), store, ...quickSleep }),
      () => store.events.size === 2,
    );
    expect(store.status).toBe("running");
  });

  it("a brand-new stream is never halted for a gap: the oldest ledger just moved; it asks again", async () => {
    const chain = new FakeChain({ latestLedger: 1_000 }).addEvents(deposit(900));
    const source = new FakeChainSource(chain);
    let first = true;
    const racing = {
      network: source.network,
      health: async () => {
        const health = await source.health();
        if (first) {
          first = false;
          chain.pruneBefore(health.oldestLedger + 5); // retention moves on right after the health check
        }
        return health;
      },
      fetchEvents: (request: Parameters<typeof source.fetchEvents>[0]) => source.fetchEvents(request),
    };
    const store = new MemoryStore();
    await runUntil(createIngestWorker({ source: racing, store, ...quickSleep }), () => store.events.size === 1);
    expect(store.status).toBe("running");
  });

  it("when another instance moved the stream first, the halt changes nothing and the worker just stops", async () => {
    const chain = new FakeChain({ latestLedger: 1_000 });
    const store = await caughtUp(chain);
    chain.closeLedgers(500).pruneBefore(1_400);
    store.halt = async () => ({ halted: false });
    const halts: HaltReport[] = [];
    const result = await runUntil(
      createIngestWorker({ source: new FakeChainSource(chain), store, ...quickSleep, onHalt: (h) => halts.push(h) }),
      () => false,
    );
    expect(result.error).toBeUndefined();
    expect(halts).toEqual([expect.objectContaining({ halted: false })]);
  });
});

describe("new destinations: watched at once, caught up, never missed (P4-T04)", () => {
  const LATE = "CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC"; // a second vault
  const pay = (ledger: number, to: string, tx = 1) => deposit(ledger, tx, to);

  it("a destination added after the cursor passed its first payment: rewinds, re-reads, misses nothing", async () => {
    const chain = new FakeChain({ latestLedger: 2_000 }).addEvents(pay(500, VAULT), pay(700, LATE), pay(1_500, VAULT));
    const store = new MemoryStore();
    const pages: boolean[] = [];
    const worker = createIngestWorker({
      source: new FakeChainSource(chain),
      store,
      ...quickSleep,
      onPage: (p) => pages.push(p.caughtUp),
    });
    await runUntil(worker, () => pages.includes(true));
    expect(store.events.size).toBe(2); // only the first vault is watched so far

    // The second vault is registered (first ledger 600) and assigned to this stream while the cursor is at 2,000.
    store.addWatch(LATE, 600);
    await runUntil(worker, () => store.events.size === 3);
    expect([...store.events.values()].some((e) => e.ledger === 700)).toBe(true); // the payment at 700 was not missed
    expect(store.catchUps[0]?.to).toBe(endOfLedgerCursor(599)); // re-read from the first ledger, 600
    expect(store.watchState.get(LATE)?.status).toBe("watching");
    expect(store.events.size).toBe(3); // the first vault's events read again created no duplicates
  });

  it("is picked up while the worker runs, on its next round (no restart needed)", async () => {
    const chain = new FakeChain({ latestLedger: 1_000 }).addEvents(pay(800, LATE));
    const store = new MemoryStore();
    let rounds = 0;
    const worker = createIngestWorker({
      source: new FakeChainSource(chain),
      store,
      sleep: (_ms, signal) => {
        rounds++;
        if (rounds === 3) store.addWatch(LATE, 700);
        return abortableSleep(1, signal);
      },
    });
    await runUntil(worker, () => store.events.size === 1);
    expect(rounds).toBeLessThanOrEqual(5);
  });

  it("an unknown first ledger catches up from the oldest ledger the RPC keeps", async () => {
    const chain = new FakeChain({ latestLedger: 3_000, oldestLedger: 50 }).addEvents(pay(60, LATE));
    const store = await (async () => {
      const s = new MemoryStore();
      const pages: boolean[] = [];
      await runUntil(
        createIngestWorker({
          source: new FakeChainSource(chain),
          store: s,
          ...quickSleep,
          onPage: (p) => pages.push(p.caughtUp),
        }),
        () => pages.includes(true),
      );
      return s;
    })();
    store.addWatch(LATE, null);
    await runUntil(
      createIngestWorker({ source: new FakeChainSource(chain), store, ...quickSleep }),
      () => store.events.size === 1,
    );
    expect(store.catchUps[0]?.to).toBe(endOfLedgerCursor(49)); // from the oldest ledger, 50
    // The RPC refuses a cursor in ledger 49 (before its window) although ledger 50 on is all kept
    // (V54): that is not a gap. The worker reads on from ledger 50 by number and keeps running.
    expect(store.status).toBe("running");
    expect(store.halts).toEqual([]);
    expect([...store.events.values()].map((e) => e.ledger)).toContain(60);
  });

  it("a first ledger the cursor has not reached yet needs no rewind", async () => {
    const chain = new FakeChain({ latestLedger: 1_000 });
    const store = new MemoryStore();
    const pages: boolean[] = [];
    await runUntil(
      createIngestWorker({
        source: new FakeChainSource(chain),
        store,
        ...quickSleep,
        onPage: (p) => pages.push(p.caughtUp),
      }),
      () => pages.includes(true),
    );
    const cursor = store.cursor;
    store.addWatch(LATE, 5_000); // registered in the future relative to the cursor
    await runUntil(
      createIngestWorker({ source: new FakeChainSource(chain), store, ...quickSleep }),
      () => store.catchUps.length === 1,
    );
    expect(store.catchUps[0]?.to).toBe(cursor);
    expect(store.cursor).toBe(cursor);
  });

  it("a new destination whose payments are already older than the RPC keeps: halt with a gap, never skip", async () => {
    const chain = new FakeChain({ latestLedger: 2_000, oldestLedger: 1_000 });
    const store = new MemoryStore();
    store.addWatch(LATE, 400);
    await runUntil(createIngestWorker({ source: new FakeChainSource(chain), store, ...quickSleep }), () => false);
    expect(store.status).toBe("halted_gap");
    expect(store.halts[0]?.details).toMatchObject({ neededLedger: 400, oldestLedger: 1_000 });
    expect(store.catchUps).toEqual([]);
  });

  /** A stream that never read anything, with only the given watches. */
  function newStream(...watches: [address: string, from: number | null][]): MemoryStore {
    const store = new MemoryStore();
    store.watched = [];
    for (const [address, from] of watches) store.addWatch(address, from);
    return store;
  }
  const ledgersOf = (store: MemoryStore) =>
    [...store.events.values()].map((event) => event.ledger).sort((a, b) => a - b);
  const read = (chain: FakeChain, store: MemoryStore, events: number) =>
    runUntil(
      createIngestWorker({ source: new FakeChainSource(chain), store, ...quickSleep }),
      () => store.events.size === events,
    );

  it("a brand-new stream starts at the first ledger of its destinations, not days before it", async () => {
    const chain = new FakeChain({ latestLedger: 50_000 }).addEvents(
      pay(49_989, LATE), // before the destination was registered
      pay(49_990, LATE),
      pay(49_995, OTHER),
    );
    const store = newStream([OTHER, 49_993], [LATE, 49_990]);
    await read(chain, store, 2);
    expect(store.catchUps).toEqual([{ to: endOfLedgerCursor(49_989), ids: expect.any(Array) }]);
    expect(store.catchUps[0]?.ids).toHaveLength(2);
    expect(ledgersOf(store)).toEqual([49_990, 49_995]);
  });

  it("a brand-new stream reads from the oldest ledger when a first ledger is unknown", async () => {
    const chain = new FakeChain({ latestLedger: 5_000, oldestLedger: 5 }).addEvents(pay(100, OTHER), pay(4_995, LATE));
    const store = newStream([OTHER, null], [LATE, 4_990]);
    await read(chain, store, 2);
    expect(store.catchUps[0]?.to).toBeNull();
    expect(ledgersOf(store)).toEqual([100, 4_995]);
  });

  it("a brand-new stream never skips what an older watch still waits for", async () => {
    // Marked as caught up, but the worker stopped before it read anything: the cursor is still empty.
    const chain = new FakeChain({ latestLedger: 5_000, oldestLedger: 5 }).addEvents(pay(100, OTHER), pay(4_995, LATE));
    for (const [from, to] of [
      [90, endOfLedgerCursor(89)],
      [null, null],
      [2, null], // older than the RPC keeps: as before, read all there is
    ] as const) {
      const store = newStream([OTHER, from], [LATE, 4_990]);
      store.watchState.set(OTHER, { from, status: "watching" });
      await read(chain, store, 2);
      expect(store.catchUps[0]?.to).toBe(to);
      expect(ledgersOf(store)).toEqual([100, 4_995]);
    }
  });

  it("stops with StaleStreamError if another instance moved the cursor meanwhile", async () => {
    const chain = new FakeChain({ latestLedger: 1_000 });
    const store = new MemoryStore();
    store.addWatch(LATE, 10);
    store.applyCatchUp = async () => ({ status: "cursor_moved", cursor: "x" });
    const result = await runUntil(
      createIngestWorker({ source: new FakeChainSource(chain), store, ...quickSleep }),
      () => false,
    );
    expect(result.error).toBeInstanceOf(StaleStreamError);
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
