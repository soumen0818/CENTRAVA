// How fast a payment on the chain becomes a credited deposit (PRD NFR-3), in the database of a busy
// business: 50,000 customers and 100,000 past deposits, next to a second business of the same size.
//
// 1. Live traffic at the real speed: a ledger every 5 s, payments in each, the real poll intervals.
//    Measured from the moment the ledger closes until the deposit is committed.
// 2. A burst: how many events the processor books per second when a queue is waiting.
import { newUuid } from "@centrava/core";
import { loadVolume } from "@centrava/db/testing";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import {
  type Indexer,
  LEDGER_MS,
  NETWORK,
  newVault,
  report,
  Server,
  sleep,
  type World,
} from "../reliability/harness.js";

const CUSTOMERS = 50_000;
const DEPOSITS = 100_000;
const LIVE_LEDGERS = 12;
const PAYMENTS_PER_LEDGER = 25;
const BURST = 2_000;

/** NFR-3: 95 of 100 deposits are credited within 10 s. */
const MAX_P95_SECONDS = 10;
/** Far below what a laptop does, so a busy CI machine passes; a processor that slows down with the
 * number of customers does not. */
const MIN_EVENTS_PER_SECOND = 40;

let server: Server;
let world: World;
let indexer: Indexer;

beforeAll(async () => {
  server = await Server.start();
  world = await server.world();
  const neighbour = newUuid();
  await world.admin.query("insert into organizations (id, name, slug) values ($1, 'Neighbour', 'neighbour')", [
    neighbour,
  ]);
  const neighbourVault = newVault();
  await world.admin.query(
    `insert into destinations (id, org_id, environment, network, kind, address, label, watch_from_ledger, status)
     select $1, $2, 'testnet', network, kind, $3, 'Vault', 199000, 'active' from destinations limit 1`,
    [neighbourVault.id, neighbour, neighbourVault.address],
  );
  const shared = { network: NETWORK, assetId: world.asset.id, streamId: newUuid(), customers: CUSTOMERS };
  await loadVolume(world.admin, {
    ...shared,
    orgId: world.orgId,
    destinationId: world.vault.id,
    deposits: DEPOSITS,
    lastLedger: 199_000,
    firstRoutingId: 1_000_000,
  });
  await loadVolume(world.admin, {
    ...shared,
    orgId: neighbour,
    destinationId: neighbourVault.id,
    deposits: DEPOSITS,
    lastLedger: 180_000,
    firstRoutingId: 1_000_000,
  });
  indexer = await world.indexer();
  await world.caughtUp();
}, 300_000);
afterAll(async () => {
  await world?.close();
  await server?.stop();
});

const percentile = (sorted: readonly number[], p: number) => sorted[Math.ceil(sorted.length * p) - 1] as number;

it("credits live payments within the target of NFR-3", async () => {
  const closedAt = new Map<number, number>();
  for (let n = 0; n < LIVE_LEDGERS; n++) {
    world.chain.closeLedgers();
    const ledger = world.chain.latestLedger;
    closedAt.set(ledger, Date.now());
    world.chain.addEvents(...Array.from({ length: PAYMENTS_PER_LEDGER }, (_, i) => world.payment(ledger, i + 1)));
    await sleep(LEDGER_MS);
  }
  await world.caughtUp(60_000);
  // `processed_at` is the start of the transaction that credits it; the next event starts after its commit.
  const rows = await world.rows<{ ledger: number; at: Date }>(
    "select ledger, processed_at as at from chain_events where ledger > 199000",
  );
  expect(rows).toHaveLength(LIVE_LEDGERS * PAYMENTS_PER_LEDGER);
  const seconds = rows.map((r) => (r.at.getTime() - (closedAt.get(r.ledger) as number)) / 1_000).sort((a, b) => a - b);
  report(
    `ledger close to credited deposit, ${rows.length} payments: p50 ${percentile(seconds, 0.5).toFixed(2)} s, ` +
      `p95 ${percentile(seconds, 0.95).toFixed(2)} s, slowest ${percentile(seconds, 1).toFixed(2)} s`,
  );
  expect(percentile(seconds, 0.95)).toBeLessThan(MAX_P95_SECONDS);
});

it("books a waiting queue fast, however many customers the business has", async () => {
  const first = world.chain.latestLedger + 1;
  world.chain.addEvents(
    ...Array.from({ length: BURST }, (_, i) => world.payment(first + Math.floor(i / 100), 1 + (i % 100))),
  );
  world.chain.closeLedgers(BURST / 100);
  await vi.waitFor(async () => expect((await world.pending()) > 0).toBe(true), { timeout: 20_000, interval: 20 });
  await world.caughtUp(120_000);
  const [span] = await world.rows<{ n: number; seconds: number }>(
    `select count(*)::int as n, extract(epoch from max(processed_at) - min(processed_at))::float8 as seconds
     from chain_events where ledger >= $1`,
    [first],
  );
  const perSecond = Math.round((span?.n as number) / (span?.seconds as number));
  report(`a burst of ${BURST} events with ${CUSTOMERS} customers: ${perSecond} per second`);
  expect(span?.n).toBe(BURST);
  expect(perSecond).toBeGreaterThan(MIN_EVENTS_PER_SECOND);
  expect(indexer.warnings).toEqual([]);
  const [unbalanced] = await world.rows<{ n: number }>(
    `select count(*)::int as n from
       (select 1 from ledger_postings group by journal_entry_id, asset_id having sum(amount) <> 0) t`,
  );
  expect(unbalanced?.n).toBe(0);
});
