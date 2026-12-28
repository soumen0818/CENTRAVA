// The reliability scenarios of testing-strategy §2.5 on the whole indexer (plan P10-T01). Each one
// breaks something while payments keep arriving, then requires `settled`: every payment recorded
// exactly once and every balance right to the last unit. See harness.ts for how time is shortened.
//
// The other rows of that table have suites of their own, which the nightly run includes:
//   killed at each step boundary   packages/db/test/integration/crash-injection.test.ts
//   any order, repeats, replays    packages/db/test/integration/processor-property.test.ts
//   webhook endpoint failures      apps/worker/test/integration/dispatch.test.ts
//   injected mismatch              apps/worker/test/integration/reconciliation.test.ts
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { text } from "node:stream/consumers";
import { createRpcEventSource, networkConfig, STELLAR_PASSPHRASES } from "@centrava/stellar";
import { FAKE_RETENTION_LEDGERS, FakeChain } from "@centrava/stellar/testing";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { READY_MAX_LAG_LEDGERS } from "../../src/metrics/indexer-monitor.js";
import { newVault, report, Server, simulated, sleep, type World } from "./harness.js";

let server: Server;
let world: World;

beforeAll(async () => {
  server = await Server.start();
});
afterAll(async () => {
  await server?.stop();
});
beforeEach(async () => {
  world = await server.world();
});
afterEach(async () => {
  await world?.close();
});

const DAY = 17_280; // ledgers

describe("the Stellar RPC", () => {
  it("does not answer for 10 minutes: backs off, alerts, then catches up without a gap", async () => {
    const indexer = await world.indexer();
    for (let i = 0; i < 5; i++) world.closeLedger();
    await world.settled();
    expect(await indexer.up("rpc")).toBe(1);

    world.chain.goDown("connection_refused");
    const callsBefore = world.chain.calls.length;
    const cursorBefore = (await world.stream()).cursorLedger;
    let ledgers = 0;
    world.startTraffic(() => ledgers++);
    await sleep(simulated(60));
    // Within a minute the alert's condition holds, and the instance says it is not ready.
    expect(await indexer.up("rpc")).toBe(0);
    expect(indexer.monitor.readiness()).toMatchObject({ ready: false, checks: { rpc: "unreachable", database: "ok" } });
    await vi.waitFor(() => expect(ledgers).toBeGreaterThanOrEqual(120), { timeout: 30_000 });

    expect((await world.stream()).cursorLedger).toBe(cursorBefore); // nothing invented meanwhile
    expect((await world.stream()).status).toBe("running"); // an outage is not a gap: never halted
    // Backed off: at most 5 tries for each 30-second cool-down.
    const tries = world.chain.calls.slice(callsBefore).filter((c) => c.method === "getEvents").length;
    expect(tries).toBeGreaterThan(5);
    expect(tries).toBeLessThanOrEqual(120);

    // Back again: the lag is known, over the alert's limit, and gone soon after.
    world.chain.goDown(null);
    await indexer.monitor.sample();
    await indexer.monitor.sample();
    expect(await indexer.up("rpc")).toBe(1);
    expect(await indexer.lag()).toBeGreaterThan(READY_MAX_LAG_LEDGERS);
    const recovered = performance.now();
    await vi.waitFor(async () => expect(await indexer.lag()).toBeLessThanOrEqual(3), { timeout: 10_000 });
    const minutes = ((performance.now() - recovered) / simulated(60)).toFixed(1);
    report(`outage of ${ledgers} ledgers, ${tries} getEvents tries, caught up after ${minutes} simulated min`);
    world.stopTraffic();
    await world.settled();
    expect(indexer.monitor.readiness().ready).toBe(true);
    expect(indexer.halts).toEqual([]);
  });

  it("takes 5 seconds for every answer: no failure cascade, the lag stays small and recovers", async () => {
    const indexer = await world.indexer();
    world.closeLedger();
    await world.settled();

    world.chain.delayMs = 5_000;
    let ledgers = 0;
    let highest = 0;
    world.startTraffic(() => {
      ledgers++;
      void indexer.lag().then((lag) => {
        highest = Math.max(highest, lag ?? 0);
      });
    });
    await vi.waitFor(() => expect(ledgers).toBeGreaterThanOrEqual(60), { timeout: 30_000 });
    report(`slow RPC: highest lag ${highest} ledgers over ${ledgers}`);
    expect(highest).toBeGreaterThan(1);
    expect(highest).toBeLessThan(15); // far from the alert's 60
    expect(indexer.warnings).toEqual([]); // the worker never failed or lost its stream

    world.chain.delayMs = 0;
    await vi.waitFor(async () => expect(await indexer.lag()).toBeLessThanOrEqual(1), { timeout: 5_000 });
    world.stopTraffic();
    await world.settled();
  });

  it("a real HTTP answer after 5 real seconds is within the client's timeout", async () => {
    const chain = new FakeChain({ latestLedger: 1_000 });
    const network = { passphrase: STELLAR_PASSPHRASES.local, protocolVersion: 30 };
    const http = createServer(async (req, res) => {
      const { method } = JSON.parse(await text(req)) as { method: string };
      // Which network it is on is asked first, once.
      const [result, delayMs] = method === "getNetwork" ? [network, 0] : [await chain.getHealth(), 5_000];
      setTimeout(() => {
        res.setHeader("content-type", "application/json");
        res.end(JSON.stringify({ jsonrpc: "2.0", id: 1, result }));
      }, delayMs);
    });
    await new Promise<void>((resolve) => http.listen(0, "127.0.0.1", resolve));
    try {
      const url = `http://127.0.0.1:${(http.address() as AddressInfo).port}`;
      const source = createRpcEventSource(networkConfig({ network: "local", rpcUrls: [url] }));
      expect((await source.health()).latestLedger).toBe(1_000);
      expect(chain.calls).toHaveLength(1); // answered the first time: no timeout, no retry
    } finally {
      http.close();
    }
  });

  it("fails now and then in every known way: nothing is lost or repeated", async () => {
    const indexer = await world.indexer();
    const failures = ["timeout", "http_503", "http_429", "rpc_internal_error", "connection_refused"] as const;
    let ledgers = 0;
    world.startTraffic(() => {
      world.chain.failNext(failures[ledgers++ % failures.length] ?? "timeout");
    });
    await vi.waitFor(() => expect(ledgers).toBeGreaterThanOrEqual(40), { timeout: 30_000 });
    world.stopTraffic();
    await world.settled();
    expect(indexer.halts).toEqual([]);
  });

  it("sends pages again, and a second look at old ledgers finds the same events: no duplicates", async () => {
    const indexer = await world.indexer({ pageLimit: 3 });
    let ledgers = 0;
    world.startTraffic(() => {
      ledgers++;
      world.chain.repeatPreviousEventsOnce();
    });
    await vi.waitFor(() => expect(ledgers).toBeGreaterThanOrEqual(30), { timeout: 30_000 });
    world.stopTraffic();
    await world.settled();
    // The cursor lost: a new process reads the whole window the RPC keeps, all of it for the second time.
    const [before] = await world.rows("select count(*)::int as n from chain_events");
    await indexer.stop();
    await world.rows("update indexer_streams set cursor = null, cursor_ledger = null");
    await world.indexer();
    await world.settled();
    expect(await world.rows("select count(*)::int as n from chain_events")).toEqual([before]);
  });

  it("delivers older events after newer ones: processed in chain order, same balances", async () => {
    // Stage 2 waits, so everything is in the queue before the first event is processed.
    const reader = await world.indexer({ processor: false });
    const late = newVault();
    const from = world.chain.latestLedger + 1;
    for (let i = 0; i < 20; i++) world.closeLedger(i % 2 === 0 ? world.vault : late);
    const stored = async (n: number) => {
      const [row] = await world.rows("select count(*)::int as n from chain_events");
      expect(row).toEqual({ n });
    };
    await vi.waitFor(() => stored(10), { timeout: 10_000 }); // only the vault Centrava knows
    // The second vault is registered late: its earlier payments are fetched now, after newer ones.
    await world.registerVault(late, from);
    await vi.waitFor(() => stored(20), { timeout: 10_000 });
    await reader.stop();

    const order = async (by: string) =>
      (await world.rows<{ eventId: string }>(`select event_id as "eventId" from chain_events order by ${by}`)).map(
        (row) => row.eventId,
      );
    const chainOrder = [...world.payments.keys()].sort();
    expect(await order("id")).not.toEqual(chainOrder); // IDs grow with time: this is the storage order
    await world.indexer();
    await world.settled();
    expect(await order("processed_at")).toEqual(chainOrder);
  });
});

describe("the database", () => {
  it("refuses statements now and then (serialization, deadlock, too many connections): retried, never half done", async () => {
    // Every 6th statement that writes one of these tables fails, whoever sends it.
    await world.rows(`
      create schema faults;
      create sequence faults.statements;
      create sequence faults.raised;
      create function faults.now_and_then() returns trigger language plpgsql security definer as $$
      declare n bigint := nextval('faults.statements');
      begin
        if n % 6 = 0 then
          perform nextval('faults.raised');
          raise exception 'injected fault %', n
            using errcode = (array['40001', '40P01', '53300'])[1 + (n / 6) % 3];
        end if;
        return null;
      end $$;
      grant usage on schema faults to centrava_system;`);
    for (const [table, operation] of [
      ["chain_events", "insert"],
      ["chain_events", "update"],
      ["indexer_streams", "update"],
      ["deposits", "insert"],
      ["outflows", "insert"],
      ["journal_entries", "insert"],
      ["ledger_postings", "insert"],
    ]) {
      await world.rows(`create trigger fault_${operation} after ${operation} on ${table}
        for each statement execute function faults.now_and_then()`);
    }
    await world.indexer();
    let ledgers = 0;
    world.startTraffic(() => ledgers++);
    await vi.waitFor(() => expect(ledgers).toBeGreaterThanOrEqual(40), { timeout: 30_000 });
    world.stopTraffic();
    await world.settled(60_000);
    const [faults] = await world.rows<{ n: number }>("select last_value::int as n from faults.raised");
    report(`${faults?.n} statements refused while ${world.payments.size} payments were recorded`);
    expect(faults?.n).toBeGreaterThan(20);
  });

  it("is away for 5 minutes: alerts, reconnects by itself, catches up", async () => {
    const indexer = await world.indexer();
    let ledgers = 0;
    world.startTraffic(() => ledgers++);
    await vi.waitFor(() => expect(ledgers).toBeGreaterThanOrEqual(10), { timeout: 10_000 });
    await world.databaseAvailable(false);
    await sleep(simulated(60));
    expect(await indexer.up("database")).toBe(0);
    expect(indexer.monitor.readiness()).toMatchObject({ ready: false, checks: { database: "unreachable", rpc: "ok" } });
    expect([indexer.holdsStream, indexer.processor.held]).toEqual([false, false]); // it knows it lost them
    await sleep(simulated(240));
    await world.databaseAvailable(true);
    await sleep(simulated(60));
    world.stopTraffic();
    await world.settled();
    await indexer.monitor.sample();
    await indexer.monitor.sample();
    expect(indexer.monitor.readiness().ready).toBe(true);
  });

  it("two indexers whose connections keep breaking, then one dies: the other takes over, nothing twice", async () => {
    const indexers = [await world.indexer(), await world.indexer()];
    let ledgers = 0;
    let killed = 0;
    world.startTraffic(() => ledgers++);
    const breakUntil = async (ledger: number) => {
      while (ledgers < ledger) {
        await sleep(simulated(20));
        killed += await world.killConnections(0.5);
      }
    };
    await breakUntil(50);
    // Calm for a moment: exactly one reads and exactly one processes, never both or neither.
    const one = (holds: (indexer: (typeof indexers)[number]) => boolean) =>
      vi.waitFor(
        () => {
          const holders = indexers.filter(holds);
          expect(holders).toHaveLength(1);
          return holders[0];
        },
        { timeout: 10_000 },
      );
    await one((i) => i.holdsStream);
    const processing = await one((i) => i.processor.held);
    const standby = indexers.find((i) => i !== processing);
    await processing?.stop();
    await vi.waitFor(() => expect([standby?.holdsStream, standby?.processor.held]).toEqual([true, true]), {
      timeout: 3_000, // a fraction of this when the machine is free
    });
    await breakUntil(ledgers + 30);
    world.stopTraffic();
    await world.settled();
    report(`${killed} connections broken over ${ledgers} ledgers`);
    expect(killed).toBeGreaterThan(20);
  });
});

describe("an indexer that was switched off", () => {
  /** One for the operator, and one for the business whose vault is no longer read. */
  const expectCritical = async (type: string) => {
    const found = await world.rows(
      `select type, status, org_id = $1 as business from exceptions where severity = 'critical' order by business`,
      [world.orgId],
    );
    expect(found).toEqual([
      { type, status: "open", business: false },
      { type, status: "open", business: true },
    ]);
  };

  it("for 6 days: the RPC still keeps those ledgers, so every payment is found", async () => {
    const first = await world.indexer();
    world.closeLedger();
    await world.settled();
    await first.stop();
    for (let i = 0; i < 60; i++) {
      world.chain.closeLedgers(DAY / 10);
      world.closeLedger();
    }
    await world.indexer();
    await world.settled();
  });

  it("for 8 days: halts with a critical exception and never skips the lost ledgers", async () => {
    const first = await world.indexer();
    world.closeLedger();
    await world.settled();
    await first.stop();
    const before = await world.stream();
    const known = new Map(world.payments);
    world.closeLedger(); // this payment falls out of the window
    world.chain.closeLedgers(8 * DAY);
    world.closeLedger(); // this one could be read, but only by skipping the first
    expect(world.chain.latestLedger - (before.cursorLedger ?? 0)).toBeGreaterThan(FAKE_RETENTION_LEDGERS);

    const second = await world.indexer();
    await vi.waitFor(() => expect(second.halts).toHaveLength(1), { timeout: 10_000 });
    await sleep(simulated(60)); // and it stays halted
    expect(await world.stream()).toEqual({ ...before, status: "halted_gap" });
    await expectCritical("indexer_gap");
    expect(await second.metric("stream_status", { stream: "0", status: "halted_gap" })).toBe(1);
    expect(second.halts).toHaveLength(1);
    world.payments.clear();
    for (const [id, payment] of known) world.payments.set(id, payment);
    await world.expectExact(); // what was recorded before stays, and nothing after the gap was added
  });

  it("while testnet was reset: halts instead of reading another chain into the same books", async () => {
    const first = await world.indexer();
    world.closeLedger();
    await world.settled();
    const before = await world.stream();
    // While it runs, the network starts again from ledger 1.
    world.chain.resetNetwork(1_000);
    await vi.waitFor(() => expect(first.halts.map((h) => h.reason)).toEqual(["halted_reset"]), { timeout: 10_000 });
    const known = new Map(world.payments);
    for (let i = 0; i < 5; i++) world.closeLedger();
    await first.stop();
    // Starting it again changes nothing: only an operator can move to the new network epoch.
    const second = await world.indexer();
    await sleep(simulated(60));
    expect(second.holdsStream).toBe(false);
    expect(await world.stream()).toEqual({ ...before, status: "halted_reset" });
    await expectCritical("indexer_reset");
    world.payments.clear();
    for (const [id, payment] of known) world.payments.set(id, payment);
    await world.expectExact();
  });
});
