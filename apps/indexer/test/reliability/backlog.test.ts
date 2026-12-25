// A backlog of 100,000 events (testing-strategy §2.5): an indexer that was off, or a business that
// connects a busy vault. The whole indexer must work it off in time and with bounded memory, and the
// result must be exact.
//
//   BACKLOG_EVENTS=20000 pnpm test:reliability backlog     (a quicker run)
import { setFlagsFromString } from "node:v8";
import { runInNewContext } from "node:vm";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { report, Server, type World } from "./harness.js";

const EVENTS = Number(process.env["BACKLOG_EVENTS"] ?? 100_000);
const EVENTS_PER_LEDGER = 10;
/** 100,000 events within an hour, on a small CI machine too. P10-T02 measures and raises the real speed. */
const MIN_EVENTS_PER_SECOND = 28;
/** How much the heap may grow while working. A few pages of 1,000 events fit easily; the backlog does not. */
const MAX_HEAP_GROWTH_MB = 150;

let server: Server;
let world: World;

beforeAll(async () => {
  server = await Server.start();
  world = await server.world();
});
afterAll(async () => {
  await world?.close();
  await server?.stop();
});

setFlagsFromString("--expose-gc");
const collectGarbage = runInNewContext("gc") as () => void;
/** The heap that is really in use, after a full collection. */
const heapMb = () => {
  collectGarbage();
  return process.memoryUsage().heapUsed / 1024 / 1024;
};

it(`works off ${EVENTS.toLocaleString("en")} events in time, with bounded memory`, {
  timeout: 65 * 60_000,
}, async () => {
  const events = [];
  const first = world.chain.latestLedger + 1;
  for (let n = 0; n < EVENTS; n++) {
    events.push(world.payment(first + Math.floor(n / EVENTS_PER_LEDGER), 1 + (n % EVENTS_PER_LEDGER)));
  }
  world.chain.addEvents(...events);
  events.length = 0;
  world.chain.closeLedgers(Math.ceil(EVENTS / EVENTS_PER_LEDGER));

  const before = heapMb(); // the simulated chain lives in this process too: it is part of the baseline
  let highest = before;
  const started = performance.now();
  await world.indexer();
  let readAfter = 0;
  await vi.waitFor(
    async () => {
      highest = Math.max(highest, heapMb());
      const read = (await world.stream()).cursorLedger === world.chain.latestLedger;
      if (read && readAfter === 0) readAfter = performance.now() - started;
      expect(read).toBe(true);
      expect(await world.pending()).toBe(0);
    },
    { timeout: (EVENTS / MIN_EVENTS_PER_SECOND) * 1_000, interval: 1_000 },
  );
  const seconds = (performance.now() - started) / 1_000;
  report(
    `${EVENTS} events: read in ${(readAfter / 1_000).toFixed(0)} s, processed in ${seconds.toFixed(0)} s ` +
      `(${Math.round(EVENTS / seconds)} per second), heap +${(highest - before).toFixed(0)} MB at most`,
  );
  expect(highest - before).toBeLessThan(MAX_HEAP_GROWTH_MB);
  await world.expectExact();
});
