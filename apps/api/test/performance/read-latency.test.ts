// How long the API takes to answer a busy business: 50,000 customers and 100,000 deposits, next to a
// second business of the same size (row-level security must not make one pay for the other). Every
// list with the filters it offers, including those that match nothing or only old rows: those are
// the requests that read a whole table when an index is missing.
import type { AddressInfo } from "node:net";
import { newUuid, toPublicId, type Uuid } from "@centrava/core";
import { runMigrations } from "@centrava/db";
import { closePool, loadVolume, startTestDatabase, type TestDatabase } from "@centrava/db/testing";
import type { NestExpressApplication } from "@nestjs/platform-express";
import pg from "pg";
import { afterAll, beforeAll, expect, it } from "vitest";
import { createTestApp } from "../../src/test-support/app.js";
import { FakeChainReader } from "../../src/test-support/chain.js";
import { testApiEnv } from "../../src/test-support/env.js";
import { APP_URL, Dashboard, Outbox, type TestUser } from "../integration/support/dashboard.js";
import { randomAccountAddress, randomContractAddress } from "../integration/support/strkey.js";

const NETWORK = "stellar:local" as const;
const CUSTOMERS = 50_000;
const DEPOSITS = 100_000;
const REQUESTS = 40;
const CONCURRENCY = 8;
/**
 * 95 of 100 requests answered within this time, with eight running at once. The nightly run allows
 * 500: GitHub's machines take two to three times as long as a laptop, and share their processors.
 */
const MAX_P95_MS = Number(process.env["API_MAX_P95_MS"] ?? 250);

let database: TestDatabase;
let admin: pg.Pool;
let app: NestExpressApplication;
let url: string;
let owner: TestUser;
const ids: Record<string, string> = {};

const report = (line: string): void => void process.stdout.write(`  measured: ${line}\n`);

beforeAll(async () => {
  database = await startTestDatabase();
  await runMigrations(database.urls.owner);
  admin = new pg.Pool({ connectionString: database.urls.superuser, max: 2 });
  const outbox = new Outbox();
  app = await createTestApp({
    env: testApiEnv({ DATABASE_URL_APP: database.urls.app, DATABASE_URL_AUTH: database.urls.auth, APP_URL }),
    emailSender: outbox,
    chainReader: new FakeChainReader(NETWORK),
  });
  await app.listen(0, "127.0.0.1");
  url = `http://127.0.0.1:${(app.getHttpServer().address() as AddressInfo).port}`;
  const dashboard = new Dashboard(app, outbox, admin);
  owner = await dashboard.newUser();
  const orgId = await dashboard.newOrganization(owner);

  const assetId = newUuid();
  await admin.query(
    `insert into assets (id, network, contract_id, kind, code, issuer, decimals, display_symbol, display_name, verified)
     values ($1, $2, $3, 'sac_classic', 'USDC', $4, 7, 'USDC', 'USDC', true)`,
    [assetId, NETWORK, randomContractAddress(), randomAccountAddress()],
  );
  const neighbour = newUuid();
  await admin.query("insert into organizations (id, name, slug) values ($1, 'Neighbour', 'neighbour')", [neighbour]);
  for (const [org, lastLedger] of [
    [neighbour, 180_000],
    [orgId, 199_000],
  ] as const) {
    const destinationId = newUuid();
    await admin.query(
      `insert into destinations (id, org_id, environment, network, kind, address, label, watch_from_ledger)
       values ($1, $2, 'testnet', $3, 'vault_contract', $4, 'Vault', 1)`,
      [destinationId, org, NETWORK, randomContractAddress()],
    );
    await admin.query(
      `insert into destination_assets (org_id, environment, destination_id, asset_id, network)
       values ($1, 'testnet', $2, $3, $4)`,
      [org, destinationId, assetId, NETWORK],
    );
    await loadVolume(admin, {
      orgId: org,
      network: NETWORK,
      destinationId,
      assetId,
      streamId: newUuid(),
      customers: CUSTOMERS,
      deposits: DEPOSITS,
      lastLedger,
      firstRoutingId: 1_000_000,
    });
    ids["destination"] = toPublicId("dst", destinationId);
  }
  ids["asset"] = toPublicId("ast", assetId);
  // One deposit from the middle of the history, and the customer with the most deposits.
  const { rows } = await admin.query(
    `select d.id, d.tx_hash, d.customer_id, d.deposit_address_id, d.journal_entry_id, a.encoded_address,
            (select id from outbox_events where event_key = 'deposit.credited:' || d.id) as event_id,
            (select id from webhook_endpoints where org_id = $1) as endpoint_id
     from deposits d join deposit_addresses a on a.id = d.deposit_address_id
     where d.org_id = $1 and d.customer_id is not null order by d.id offset 50000 limit 1`,
    [orgId],
  );
  const middle = rows[0];
  const busiest = await admin.query(
    "select customer_id from deposits where org_id = $1 and customer_id is not null group by 1 order by count(*) desc limit 1",
    [orgId],
  );
  const exception = await admin.query("select id from exceptions where org_id = $1 order by id limit 1", [orgId]);
  Object.assign(ids, {
    deposit: toPublicId("dep", middle.id),
    hash: middle.tx_hash,
    customer: toPublicId("cus", middle.customer_id),
    busiest: toPublicId("cus", busiest.rows[0].customer_id),
    address: toPublicId("addr", middle.deposit_address_id),
    encoded: middle.encoded_address,
    entry: toPublicId("je", middle.journal_entry_id),
    event: toPublicId("evt", middle.event_id as Uuid),
    endpoint: toPublicId("we", middle.endpoint_id as Uuid),
    exception: toPublicId("exc", exception.rows[0].id as Uuid),
  });
}, 300_000);

afterAll(async () => {
  await app?.close();
  await closePool(admin);
  await database?.stop();
});

const daysAgo = (days: number) => new Date(Date.now() - days * 86_400_000).toISOString();

/** Every read of the API that grows with the business, as [path, query]. `{name}` is filled from `ids`. */
const READS: readonly string[] = [
  "/v1/destinations",
  "/v1/customers",
  "/v1/customers?external_ref=user_25000",
  "/v1/customers/{customer}",
  "/v1/customers/{busiest}/balances",
  "/v1/deposit-addresses",
  "/v1/deposit-addresses?customer={customer}",
  "/v1/deposit-addresses?destination={destination}",
  "/v1/deposit-addresses?address={encoded}",
  "/v1/deposits",
  "/v1/deposits?limit=100",
  "/v1/deposits?starting_after={deposit}",
  "/v1/deposits?status=credited",
  "/v1/deposits?status=unmatched",
  "/v1/deposits?status=failed",
  "/v1/deposits?customer={busiest}",
  "/v1/deposits?customer={customer}",
  "/v1/deposits?deposit_address={address}",
  "/v1/deposits?destination={destination}",
  "/v1/deposits?asset={asset}",
  "/v1/deposits?exception={exception}",
  "/v1/deposits?transaction_hash={hash}",
  "/v1/deposits?created[lt]=DAYS59",
  "/v1/deposits?created[gte]=DAYS1&created[lt]=DAYS0",
  "/v1/deposits?ledger[lt]=189100",
  "/v1/deposits?ledger[gte]=198900",
  "/v1/deposits/{deposit}",
  "/v1/deposits/{deposit}?expand[]=evidence",
  "/v1/deposit-totals?created[gte]=DAYS1",
  "/v1/deposit-totals?created[gte]=DAYS30&interval=day",
  "/v1/outflows",
  "/v1/outflows?classification_status=unclassified",
  "/v1/outflows?transaction_hash={hash}",
  "/v1/balances",
  "/v1/balances?as_of_ledger=195000",
  "/v1/ledger/entries",
  "/v1/ledger/entries?type=deposit_suspense",
  "/v1/ledger/entries?type=reversal",
  "/v1/ledger/entries?deposit={deposit}",
  "/v1/ledger/entries?created[lt]=DAYS59",
  "/v1/ledger/entries?ledger[lt]=189100",
  "/v1/ledger/entries/{entry}",
  "/v1/exceptions",
  "/v1/exceptions?status=open",
  "/v1/exceptions?status=dismissed",
  "/v1/exceptions?type=posting_failed",
  "/v1/exceptions?severity=critical",
  "/v1/exceptions/{exception}",
  "/v1/events",
  "/v1/events?type=deposit.unmatched",
  "/v1/events?type=outflow.detected",
  "/v1/events?created[lt]=DAYS59",
  "/v1/events/{event}",
  "/v1/webhook-deliveries",
  "/v1/webhook-deliveries?endpoint={endpoint}",
  "/v1/webhook-deliveries?event={event}",
  "/v1/webhook-deliveries?deposit={deposit}",
  "/v1/webhook-deliveries?status=dead",
  "/v1/webhook-deliveries?status=succeeded",
  "/v1/webhook-deliveries?created[lt]=DAYS59",
  "/v1/reconciliation-runs",
  "/v1/indexer/status",
  "/v1/audit-logs",
];

const filled = (path: string) =>
  path
    .replace(/\{(\w+)\}/g, (_, name: string) => ids[name] as string)
    .replace(/DAYS(\d+)/g, (_, days: string) => encodeURIComponent(daysAgo(Number(days))));

async function timed(path: string): Promise<number> {
  const started = performance.now();
  const response = await fetch(url + path, { headers: Dashboard.headers(owner) });
  const body = await response.text();
  if (response.status !== 200) throw new Error(`${path}: ${response.status} ${body.slice(0, 300)}`);
  return performance.now() - started;
}

it(`answers every read within ${MAX_P95_MS} ms (p95)`, async () => {
  // Once each first: connections open, code compiled, and a wrong request shows at once.
  const refused = (await Promise.allSettled(READS.map((path) => timed(filled(path))))).filter(
    (r) => r.status === "rejected",
  );
  expect(refused.map((r) => String(r.reason))).toEqual([]);
  const all: number[] = [];
  const results: { path: string; p50: number; p95: number }[] = [];
  for (const path of READS) {
    const target = filled(path);
    const times: number[] = [];
    // A request that needs seconds is slow after a few tries already.
    let left = REQUESTS;
    await Promise.all(
      Array.from({ length: CONCURRENCY }, async () => {
        while (left-- > 0) {
          const ms = await timed(target);
          times.push(ms);
          if (ms > 1_000) left = 0;
        }
      }),
    );
    times.sort((a, b) => a - b);
    all.push(...times);
    const at = (p: number) => times[Math.ceil(times.length * p) - 1] as number;
    results.push({ path, p50: at(0.5), p95: at(0.95) });
  }
  results.sort((a, b) => b.p95 - a.p95);
  all.sort((a, b) => a - b);
  report(
    `${all.length} requests, ${CONCURRENCY} at once: p50 ${all[Math.floor(all.length / 2)]?.toFixed(0)} ms, ` +
      `p95 ${all[Math.floor(all.length * 0.95)]?.toFixed(0)} ms; the slowest reads (p50 / p95):`,
  );
  for (const r of results.slice(0, Number(process.env["SHOW"] ?? 8))) {
    report(`  ${r.p50.toFixed(0)} / ${r.p95.toFixed(0)} ms  ${r.path}`);
  }
  expect(results.filter((r) => r.p95 > MAX_P95_MS)).toEqual([]);
});
