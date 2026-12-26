// End to end on a real local Stellar network (plans P4-T11 and P6-T08): the built indexer and the
// built worker run as their own processes against a throwaway PostgreSQL and the quickstart RPC,
// exactly as deployed.
//
//   deploy the vault (the real `stellar:deploy-vault` CLI) → register it with two customers and a
//   webhook endpoint (a test HTTP server on 127.0.0.1) → start the indexer and the worker →
//   customers pay SAC transfers to their W addresses → each is a credited deposit within 10 s → an
//   unknown W address and the plain C address are unmatched → the operator withdraws → an outflow
//   with its ledger entry within 10 s → the ledger equals the vault's on-chain balance → every event
//   reaches the endpoint, and its signature verifies with the Standard Webhooks reference library
//   (`standardwebhooks`) → the worker's reconciliation matches the vault, and after a fake posting is
//   injected into the ledger it reports exactly that difference (P8-T02) → the indexer's process is killed
//   three times while payments arrive, and all ledgers are replayed: every payment is booked once
//   (P10-T07) → SIGTERM stops both processes cleanly.
//
// Needs the local network (`pnpm dev:infra`), Docker, stellar-cli and the release Wasm. Run with
// `pnpm test:chain` (CI job "Chain integration (local network)"). Play money only.
import { type ChildProcess, execFile, spawn } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer as createHttpServer, type IncomingHttpHeaders, type Server } from "node:http";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import { newUuid, toPublicId, type Uuid } from "@centrava/core";
import { STELLAR_PASSPHRASES } from "@centrava/core/env";
import { createSecretBox, generateWebhookSecret } from "@centrava/core/webhooks";
import { runMigrations, seedDemo } from "@centrava/db";
import { startTestDatabase, type TestDatabase } from "@centrava/db/testing";
import { muxedContractStrategy, randomRoutingId } from "@centrava/stellar";
import {
  Address,
  Asset,
  BASE_FEE,
  Keypair,
  nativeToScVal,
  Operation,
  rpc,
  TransactionBuilder,
  xdr,
} from "@stellar/stellar-sdk";
import pg from "pg";
import { Webhook } from "standardwebhooks";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const run = promisify(execFile);
const repoRoot = resolve(import.meta.dirname, "../../../..");
const RPC_URL = process.env["STELLAR_LOCAL_RPC_URL"] ?? "http://localhost:8000/rpc";
const PASSPHRASE = STELLAR_PASSPHRASES.local;
/** Seeded by `seedDemo`: the native XLM SAC of the local network, verified. */
const XLM_ASSET_ID = "019414c0-0000-7000-8000-00000000a002";
const CREDIT_WITHIN_MS = 10_000;

const server = new rpc.Server(RPC_URL, { allowHttp: true });
const payer = Keypair.random();
const orgId = "01a2a300-0000-7000-8000-0000000e2e01";
const destinationId = "01a2a300-0000-7000-8000-0000000e2e02";
const customers = [
  { id: "01a2a300-0000-7000-8000-0000000e2e11", routingId: randomRoutingId(), amount: 12_000_000n },
  { id: "01a2a300-0000-7000-8000-0000000e2e12", routingId: 1_001n, amount: 34_000_000n },
] as const;

let database: TestDatabase;
let admin: pg.Client;
let configHome = "";
let operator: Keypair;
let xlmSac = "";
let vault = "";
let indexer: ChildProcess;
let indexerUrl = "";
const logs: string[] = [];

// The business's webhook receiver and the worker that sends to it (P6-T08).
const endpointId = "01a2a300-0000-7000-8000-0000000e2e21";
/** A test-only key for sealing the endpoint secret (the worker gets the same one). */
const WEBHOOK_KEK = "e2e-test-only-kek-0123456789abcdef0123456789";
const webhookSecret = generateWebhookSecret();
interface ReceivedWebhook {
  readonly headers: IncomingHttpHeaders;
  readonly body: string;
  readonly receivedAt: number;
}
const received: ReceivedWebhook[] = [];
let receiver: Server;
let worker: ChildProcess;
let workerUrl = "";
const workerLogs: string[] = [];

// ---------------------------------------------------------------- chain helpers

async function stellarCli(args: readonly string[]): Promise<string> {
  try {
    const { stdout } = await run("stellar", [...args], {
      timeout: 300_000,
      maxBuffer: 16 * 1024 * 1024,
      env: { ...process.env, XDG_CONFIG_HOME: configHome },
    });
    return stdout;
  } catch (error) {
    const stderr = (error as { stderr?: string }).stderr?.trim().split("\n").slice(-3).join(" ") ?? "";
    throw new Error(stderr === "" ? (error as Error).message : stderr);
  }
}

async function fund(address: string): Promise<void> {
  const url = new URL("/friendbot", RPC_URL);
  url.searchParams.set("addr", address);
  for (let attempt = 0; attempt < 30; attempt++) {
    if ((await fetch(url).catch(() => undefined))?.ok === true) return;
    await sleep(2_000);
  }
  throw new Error(`friendbot did not fund ${address}`);
}

/** Builds, simulates, signs and sends one operation; resolves when the transaction succeeded. */
async function submit(signer: Keypair, operation: xdr.Operation): Promise<void> {
  const account = await server.getAccount(signer.publicKey());
  const tx = new TransactionBuilder(account, { fee: BASE_FEE, networkPassphrase: PASSPHRASE })
    .addOperation(operation)
    .setTimeout(60)
    .build();
  const prepared = await server.prepareTransaction(tx);
  prepared.sign(signer);
  const sent = await server.sendTransaction(prepared);
  if (sent.status === "ERROR") throw new Error(`transaction rejected: ${sent.errorResult?.toXdr("base64") ?? "?"}`);
  const result = await server.pollTransaction(sent.hash, { attempts: 60 });
  if (result.status !== "SUCCESS") throw new Error(`transaction ${sent.hash} ended as ${result.status}`);
}

const payTo = (to: string, amount: bigint) =>
  submit(
    payer,
    Operation.invokeContractFunction({
      contract: xlmSac,
      function: "transfer",
      args: [
        new Address(payer.publicKey()).toScVal(),
        new Address(to).toScVal(),
        nativeToScVal(amount, { type: "i128" }),
      ],
    }),
  );

// ---------------------------------------------------------------- database and process helpers

const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms));
/** Measured latencies go to the test output (CI logs). */
const report = (line: string) => process.stdout.write(`${line}\n`);

/** Polls `check` every 200 ms until it returns a value; returns it and how long it took. */
async function waitFor<T>(what: string, check: () => Promise<T | undefined>, timeoutMs: number) {
  const started = Date.now();
  for (;;) {
    const value = await check();
    if (value !== undefined) return { value, ms: Date.now() - started };
    if (Date.now() - started > timeoutMs) {
      throw new Error(
        `timed out after ${timeoutMs} ms waiting for ${what}\n--- indexer log ---\n${logs.slice(-40).join("")}` +
          `\n--- worker log ---\n${workerLogs.slice(-40).join("")}`,
      );
    }
    await sleep(200);
  }
}

async function freePort(): Promise<number> {
  const probe = createServer();
  await new Promise<void>((done) => probe.listen(0, "127.0.0.1", done));
  const address = probe.address();
  await new Promise((done) => probe.close(done));
  if (address === null || typeof address === "string") throw new Error("no port");
  return address.port;
}

async function one<T extends pg.QueryResultRow>(text: string, values: unknown[] = []): Promise<T | undefined> {
  return (await admin.query<T>(text, values)).rows[0];
}

/** Sum of postings of one ledger account of the destination's organization, in XLM stroops. */
async function balance(type: string, ref: { destinationId?: string; customerId?: string }): Promise<bigint> {
  const row = await one<{ balance: string | null }>(
    `select sum(p.amount)::text as balance from ledger_postings p join ledger_accounts a on a.id = p.account_id
      where a.org_id = $1 and a.type = $2 and a.asset_id = $3
        and a.destination_id is not distinct from $4 and a.customer_id is not distinct from $5`,
    [orgId, type, XLM_ASSET_ID, ref.destinationId ?? null, ref.customerId ?? null],
  );
  return BigInt(row?.balance ?? "0");
}

/** The indexer, as deployed: the built app in its own process. Resolves when it holds the stream. */
async function startIndexer(): Promise<void> {
  const port = await freePort();
  indexerUrl = `http://127.0.0.1:${port}`;
  indexer = spawn("node", [resolve(repoRoot, "apps/indexer/dist/main.js")], {
    env: {
      PATH: process.env["PATH"],
      NODE_ENV: "production",
      LOG_LEVEL: "info",
      INDEXER_PORT: String(port),
      DATABASE_URL_SYSTEM: database.urls.system,
      STELLAR_NETWORK: "local",
      STELLAR_RPC_URLS: RPC_URL,
      STELLAR_NETWORK_PASSPHRASE: PASSPHRASE,
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  indexer.stdout?.on("data", (chunk: Buffer) => logs.push(chunk.toString()));
  indexer.stderr?.on("data", (chunk: Buffer) => logs.push(chunk.toString()));
  // Ready and holding the stream (the vault is watched from its registration ledger).
  await waitFor(
    "the indexer to be ready and hold the stream",
    async () => {
      const response = await fetch(`${indexerUrl}/readyz`).catch(() => undefined);
      if (response?.status !== 200) return undefined;
      const body = (await response.json()) as { role: { streams: number[]; processor: boolean } };
      return body.role.streams.includes(0) && body.role.processor ? body : undefined;
    },
    60_000,
  );
}

// ---------------------------------------------------------------- setup

beforeAll(async () => {
  // Chain: a funded payer, the native SAC, and a vault deployed with the real CLI.
  configHome = await mkdtemp(join(tmpdir(), "centrava-e2e-"));
  await fund(payer.publicKey());
  xlmSac = Asset.native().contractId(PASSPHRASE);
  // A fresh network has no token contracts: deploy native XLM's SAC once (anyone may).
  const sacExists = await server.getContractData(xlmSac, xdr.ScVal.scvLedgerKeyContractInstance()).then(
    () => true,
    () => false,
  );
  if (!sacExists) await submit(payer, Operation.createStellarAssetContract({ asset: Asset.native() }));
  await stellarCli([
    "keys",
    "generate",
    "e2e-admin",
    "--rpc-url",
    RPC_URL,
    "--network-passphrase",
    PASSPHRASE,
    "--fund",
  ]);
  operator = Keypair.fromSecret((await stellarCli(["keys", "secret", "e2e-admin"])).trim());
  const { stdout } = await run(
    "node",
    [
      resolve(repoRoot, "packages/stellar/dist/cli/deploy-vault.js"),
      ...["--network", "local", "--rpc-url", RPC_URL, "--source", "e2e-admin", "--allow-asset", "native"],
      ...["--operator", operator.publicKey(), "--pauser", payer.publicKey(), "--json"],
    ],
    { timeout: 300_000, env: { ...process.env, XDG_CONFIG_HOME: configHome } },
  );
  vault = (JSON.parse(stdout) as { vault: string }).vault;
  expect(vault).toMatch(/^C[A-Z2-7]{55}$/);
  const registeredAt = (await server.getLatestLedger()).sequence;

  // Database: migrated, the asset catalogue, and the business's registration of its vault.
  database = await startTestDatabase();
  await runMigrations(database.urls.owner);
  await seedDemo(database.urls.owner);
  admin = new pg.Client({ connectionString: database.urls.superuser });
  await admin.connect();
  await admin.query("insert into organizations (id, name, slug) values ($1, 'E2E business', 'e2e-business')", [orgId]);
  await admin.query(
    `insert into destinations (id, org_id, environment, network, kind, address, label, watch_from_ledger)
     values ($1, $2, 'testnet', 'stellar:local', 'vault_contract', $3, 'E2E vault', $4)`,
    [destinationId, orgId, vault, registeredAt],
  );
  await admin.query(
    `insert into destination_assets (org_id, environment, destination_id, asset_id, network)
     values ($1, 'testnet', $2, $3, 'stellar:local')`,
    [orgId, destinationId, XLM_ASSET_ID],
  );
  for (const customer of customers) {
    const encoded = muxedContractStrategy.encode({ kind: "vault_contract", address: vault }, customer.routingId);
    await admin.query("insert into customers (id, org_id, environment, external_ref) values ($1, $2, 'testnet', $3)", [
      customer.id,
      orgId,
      `user-${customer.routingId}`,
    ]);
    await admin.query(
      `insert into deposit_addresses (id, org_id, environment, customer_id, destination_id, strategy, routing_id,
                                      encoded_address, encoding_version)
       values (gen_random_uuid(), $1, 'testnet', $2, $3, $4, $5, $6, $7)`,
      [
        orgId,
        customer.id,
        destinationId,
        encoded.strategy,
        encoded.routingId,
        encoded.encodedAddress,
        encoded.encodingVersion,
      ],
    );
  }

  // The business's webhook endpoint: a test HTTP server, registered (created before any payment, so
  // it receives every event) with its secret sealed the way the API stores it.
  receiver = createHttpServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on("data", (chunk: Buffer) => chunks.push(chunk));
    request.on("end", () => {
      received.push({ headers: request.headers, body: Buffer.concat(chunks).toString("utf8"), receivedAt: Date.now() });
      response.writeHead(204).end();
    });
  });
  await new Promise<void>((done) => receiver.listen(0, "127.0.0.1", done));
  const receiverAddress = receiver.address();
  if (receiverAddress === null || typeof receiverAddress === "string") throw new Error("no receiver port");
  await admin.query(
    `insert into webhook_endpoints (id, org_id, environment, url, event_types, secret_ciphertext, created_by)
     values ($1, $2, 'testnet', $3, '{}', $4, $5)`,
    [
      endpointId,
      orgId,
      `http://127.0.0.1:${receiverAddress.port}/webhooks/centrava`,
      createSecretBox(WEBHOOK_KEK).seal(webhookSecret, { orgId, environment: "testnet", endpointId }),
      orgId,
    ],
  );

  // The worker, as deployed. NODE_ENV=development only because the receiver is plain http on
  // 127.0.0.1, which ALLOW_HTTP_WEBHOOKS allows for testnet endpoints and production refuses.
  const workerPort = await freePort();
  workerUrl = `http://127.0.0.1:${workerPort}`;
  worker = spawn("node", [resolve(repoRoot, "apps/worker/dist/main.js")], {
    env: {
      PATH: process.env["PATH"],
      NODE_ENV: "development",
      LOG_LEVEL: "info",
      WORKER_PORT: String(workerPort),
      DATABASE_URL_SYSTEM: database.urls.system,
      WEBHOOK_SECRET_KEK: WEBHOOK_KEK,
      ALLOW_HTTP_WEBHOOKS: "true",
      STELLAR_NETWORK: "local",
      STELLAR_RPC_URLS: RPC_URL,
      STELLAR_NETWORK_PASSPHRASE: PASSPHRASE,
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  worker.stdout?.on("data", (chunk: Buffer) => workerLogs.push(chunk.toString()));
  worker.stderr?.on("data", (chunk: Buffer) => workerLogs.push(chunk.toString()));
  await waitFor(
    "the worker to be ready",
    async () => ((await fetch(`${workerUrl}/readyz`).catch(() => undefined))?.status === 200 ? true : undefined),
    60_000,
  );

  await startIndexer();
}, 600_000);

afterAll(async () => {
  if (indexer !== undefined && indexer.exitCode === null) {
    indexer.kill("SIGKILL");
  }
  if (worker !== undefined && worker.exitCode === null) {
    worker.kill("SIGKILL");
  }
  if (receiver !== undefined) await new Promise((done) => receiver.close(done));
  await admin?.end();
  await database?.stop();
  if (configHome !== "") await rm(configHome, { recursive: true, force: true });
});

// ---------------------------------------------------------------- the end-to-end checks

describe("end to end on the local network (P4-T11, P6-T08)", () => {
  it("credits each customer's W-address payment within 10 s", async () => {
    for (const customer of customers) {
      const { encodedAddress } = muxedContractStrategy.encode(
        { kind: "vault_contract", address: vault },
        customer.routingId,
      );
      expect(encodedAddress).toMatch(/^W/);
      await payTo(encodedAddress, customer.amount);
      const { value: deposit, ms } = await waitFor(
        `the deposit of customer ${customer.routingId}`,
        () =>
          one<{ amount: string; attribution_status: string; posting_status: string; customer_id: string }>(
            `select amount::text, attribution_status, posting_status, customer_id from deposits
              where destination_id = $1 and routing_value = $2`,
            [destinationId, customer.routingId.toString()],
          ),
        CREDIT_WITHIN_MS,
      );
      expect(deposit).toEqual({
        amount: customer.amount.toString(),
        attribution_status: "attributed",
        posting_status: "posted",
        customer_id: customer.id,
      });
      report(`deposit to routing ID ${customer.routingId} credited ${ms} ms after the transaction succeeded`);
      expect(ms).toBeLessThanOrEqual(CREDIT_WITHIN_MS);
      expect(await balance("customer_liability", { customerId: customer.id })).toBe(-customer.amount);
    }
  });

  it("records an unknown W address and the plain C address as unmatched, to suspense", async () => {
    const unknownId = 2n ** 62n + 7n;
    const unknown = muxedContractStrategy.encode({ kind: "vault_contract", address: vault }, unknownId);
    await payTo(unknown.encodedAddress, 5_000_000n);
    await payTo(vault, 6_000_000n);
    const { value: rows } = await waitFor(
      "both unmatched deposits",
      async () => {
        const result = await admin.query<{ amount: string; unmatched_reason: string }>(
          `select amount::text, unmatched_reason from deposits
            where destination_id = $1 and attribution_status = 'unmatched' order by amount`,
          [destinationId],
        );
        return result.rowCount === 2 ? result.rows : undefined;
      },
      CREDIT_WITHIN_MS * 2,
    );
    expect(rows).toEqual([
      { amount: "5000000", unmatched_reason: "unknown_routing_id" },
      { amount: "6000000", unmatched_reason: "no_routing_id" },
    ]);
    expect(await balance("suspense", { destinationId })).toBe(-11_000_000n);
    const exceptions = await one<{ n: number }>(
      "select count(*)::int as n from exceptions where org_id = $1 and type = 'unmatched_deposit'",
      [orgId],
    );
    expect(exceptions?.n).toBe(2);
  });

  it("records the operator's withdrawal as an outflow with its ledger entry within 10 s", async () => {
    const receiver = Keypair.random();
    await fund(receiver.publicKey());
    await submit(
      operator,
      Operation.invokeContractFunction({
        contract: vault,
        function: "withdraw",
        args: [
          new Address(operator.publicKey()).toScVal(),
          new Address(xlmSac).toScVal(),
          new Address(receiver.publicKey()).toScVal(),
          nativeToScVal(3_000_000n, { type: "i128" }),
        ],
      }),
    );
    const { value: outflow, ms } = await waitFor(
      "the outflow",
      () =>
        one<{ amount: string; to_address: string; entry: string }>(
          `select o.amount::text, o.to_address, j.type as entry from outflows o
             join journal_entries j on j.id = o.journal_entry_id where o.destination_id = $1`,
          [destinationId],
        ),
      CREDIT_WITHIN_MS,
    );
    report(`withdrawal recorded ${ms} ms after the transaction succeeded`);
    expect(outflow).toEqual({ amount: "3000000", to_address: receiver.publicKey(), entry: "outflow_detected" });
    expect(ms).toBeLessThanOrEqual(CREDIT_WITHIN_MS);
    expect(await balance("unclassified_outflow", { destinationId })).toBe(3_000_000n);
  });

  it("keeps the ledger equal to the vault's on-chain balance, with one webhook event per change", async () => {
    const onChain = await server.getSACBalance(vault, Asset.native(), PASSPHRASE);
    expect(await balance("vault_holdings", { destinationId })).toBe(BigInt(onChain.balanceEntry?.amount ?? "0"));
    const outbox = await admin.query<{ type: string; n: number }>(
      "select type, count(*)::int as n from outbox_events where org_id = $1 group by type order by type",
      [orgId],
    );
    expect(outbox.rows).toEqual([
      { type: "deposit.credited", n: 2 },
      { type: "deposit.unmatched", n: 2 },
      { type: "exception.opened", n: 2 },
      { type: "outflow.detected", n: 1 },
    ]);
    const failed = await one<{ n: number }>(
      "select count(*)::int as n from chain_events where processing_status in ('pending', 'failed')",
    );
    expect(failed?.n).toBe(0);
  });

  it("delivers every event to the business's endpoint, signed: the reference library verifies each", async () => {
    const { value: events } = await waitFor(
      "the outbox events",
      async () => {
        const result = await admin.query<{ id: string; type: string; created_at: Date }>(
          "select id, type, created_at from outbox_events where org_id = $1 order by id",
          [orgId],
        );
        return result.rowCount === 7 ? result.rows : undefined;
      },
      CREDIT_WITHIN_MS,
    );
    await waitFor(
      "a webhook for every event",
      async () => (received.length >= events.length ? true : undefined),
      30_000,
    );

    // The reference implementation of Standard Webhooks checks each signature and timestamp.
    const reference = new Webhook(webhookSecret);
    const verified = received.map((webhook) => {
      const headers = Object.fromEntries(
        ["webhook-id", "webhook-timestamp", "webhook-signature"].map((name) => [name, String(webhook.headers[name])]),
      );
      const payload = reference.verify(webhook.body, headers) as {
        id: string;
        type: string;
        data: { object: unknown };
      };
      expect(payload.id).toBe(headers["webhook-id"]);
      expect(webhook.headers["content-type"]).toBe("application/json");
      expect(webhook.headers["user-agent"]).toBe("Centrava-Webhooks/1.0");
      return payload;
    });
    // Exactly one webhook per event, each the event itself.
    expect(verified.map((payload) => payload.id).sort()).toEqual(
      events.map((event) => toPublicId("evt", event.id as Uuid)).sort(),
    );
    const byType = (type: string) => verified.filter((payload) => payload.type === type);
    expect(byType("deposit.credited")).toHaveLength(2);
    expect(byType("deposit.unmatched")).toHaveLength(2);
    expect(byType("exception.opened")).toHaveLength(2);
    expect(byType("outflow.detected")).toHaveLength(1);
    expect(
      byType("deposit.credited")
        .map((payload) => (payload.data.object as { amount: string }).amount)
        .sort(),
    ).toEqual(customers.map((customer) => customer.amount.toString()).sort());
    // A tampered body is refused by the same library.
    const first = received[0];
    if (first === undefined) throw new Error("no webhook");
    expect(() =>
      reference.verify(first.body.replace('"object"', '"0bject"'), {
        "webhook-id": String(first.headers["webhook-id"]),
        "webhook-timestamp": String(first.headers["webhook-timestamp"]),
        "webhook-signature": String(first.headers["webhook-signature"]),
      }),
    ).toThrow();

    // From the event's commit (outbox_events.created_at) to the request reaching the receiver.
    const createdAt = new Map<string, number>(
      events.map((event) => [toPublicId("evt", event.id as Uuid), event.created_at.getTime()]),
    );
    const delays = received.map(
      (webhook) => webhook.receivedAt - (createdAt.get(String(webhook.headers["webhook-id"])) ?? 0),
    );
    report(`all ${events.length} webhooks received and verified; slowest ${Math.max(...delays)} ms after its event`);

    const deliveries = await admin.query<{ status: string; attempts: number; n: number }>(
      `select status, attempt_count as attempts, count(*)::int as n from webhook_deliveries
        where endpoint_id = $1 group by status, attempt_count`,
      [endpointId],
    );
    expect(deliveries.rows).toEqual([{ status: "succeeded", attempts: 1, n: 7 }]);
  });

  it("reconciles the vault, and finds a fake posting with the exact difference (P8-T02)", async () => {
    const reconcile = async () => {
      const id = newUuid();
      await admin.query(
        "insert into reconciliation_runs (id, org_id, environment, requested_by_type) values ($1, $2, 'testnet', 'system')",
        [id, orgId],
      );
      const { value } = await waitFor(
        "the reconciliation run",
        () =>
          one<{ status: string; reason: string | null; onchain: string; ledger: string; diff: string }>(
            `select r.status, r.status_reason as reason, i.onchain_balance::text as onchain,
                    i.ledger_vault_balance::text as ledger, i.diff::text as diff
               from reconciliation_runs r left join reconciliation_items i on i.run_id = r.id
              where r.id = $1 and r.status <> 'running'`,
            [id],
          ),
        30_000,
      );
      return value;
    };
    const held = (await balance("vault_holdings", { destinationId })).toString();
    expect(await reconcile()).toEqual({ status: "matched", reason: null, onchain: held, ledger: held, diff: "0" });
    const unreconciled = await one<{ n: number }>(
      `select count(*)::int as n from (select reconciliation_status from deposits where org_id = $1
         union all select reconciliation_status from outflows where org_id = $1) m where reconciliation_status <> 'reconciled'`,
      [orgId],
    );
    expect(unreconciled?.n).toBe(0);

    // A balanced entry for money that never arrived: the ledger alone looks healthy.
    const entryId = newUuid();
    await admin.query("begin");
    await admin.query(
      `insert into journal_entries (id, org_id, environment, type, source_type, source_id, ledger_seq, posting_count, actor_type)
       select $1, $2, 'testnet', 'deposit_credit', 'deposit', $3, max(ledger_seq), 2, 'system'
         from journal_entries where org_id = $2`,
      [entryId, orgId, newUuid()],
    );
    for (const [type, amount] of [
      ["vault_holdings", "777"],
      ["suspense", "-777"],
    ]) {
      await admin.query(
        `insert into ledger_postings (id, org_id, environment, journal_entry_id, account_id, asset_id, amount, ledger_seq)
         select $1, e.org_id, e.environment, e.id, a.id, a.asset_id, $2::numeric, e.ledger_seq
           from journal_entries e join ledger_accounts a on a.org_id = e.org_id and a.type = $3
          where e.id = $4`,
        [newUuid(), amount, type, entryId],
      );
    }
    await admin.query("commit");
    expect(await reconcile()).toEqual({
      status: "discrepancy",
      reason: null,
      onchain: held,
      ledger: (BigInt(held) + 777n).toString(),
      diff: "-777",
    });
    const exception = await one<{ severity: string; difference: string }>(
      `select severity, details ->> 'difference' as difference from exceptions
        where org_id = $1 and type = 'reconciliation_discrepancy' and status = 'open'`,
      [orgId],
    );
    expect(exception).toEqual({ severity: "critical", difference: "-777" });
    // Two finished runs and one new exception reach the business as webhooks as well.
    await waitFor("their webhooks", async () => (received.length >= 10 ? true : undefined), 30_000);
  });

  it("reports it in metrics and readiness", async () => {
    const metrics = await (await fetch(`${indexerUrl}/metrics`)).text();
    expect(metrics).toMatch(/centrava_deposits_total\{[^}]*attribution="attributed"[^}]*\} 2\b/);
    expect(metrics).toMatch(/centrava_deposits_total\{[^}]*attribution="unmatched"[^}]*\} 2\b/);
    // Each of the four was credited, and its delay measured.
    expect(metrics).toMatch(/centrava_deposit_credit_delay_seconds_count\{[^}]*\} 4\b/);
    expect(metrics).toMatch(/centrava_indexer_leases_held\{[^}]*lease="processor"[^}]*\} 1\b/);
    expect((await fetch(`${indexerUrl}/readyz`)).status).toBe(200);

    // A delivery is counted after its answer is stored, a moment after the receiver got it.
    const { value: workerMetrics } = await waitFor(
      "the tenth delivery to be counted",
      async () => {
        const text = await (await fetch(`${workerUrl}/metrics`)).text();
        return /centrava_webhook_delivery_attempts_total\{[^}]*result="succeeded"[^}]*\} 10\b/.test(text)
          ? text
          : undefined;
      },
      10_000,
    );
    expect(workerMetrics).toMatch(/centrava_reconciliation_runs_total\{[^}]*result="matched"[^}]*\} 1\b/);
    expect(workerMetrics).toMatch(/centrava_reconciliation_discrepancies_total\{[^}]*\} 1\b/);
  });

  it("is killed again and again while payments arrive: nothing is lost or booked twice, also after a replay", async () => {
    const [customer] = customers;
    const { encodedAddress } = muxedContractStrategy.encode(
      { kind: "vault_contract", address: vault },
      customer.routingId,
    );
    const books = async () => {
      const row = await one<{ events: number; deposits: number; entries: number; postings: number; outbox: number }>(
        `select (select count(*)::int from chain_events) as events,
                (select count(*)::int from deposits where org_id = $1) as deposits,
                (select count(*)::int from journal_entries where org_id = $1) as entries,
                (select count(*)::int from ledger_postings where org_id = $1) as postings,
                (select count(*)::int from outbox_events where org_id = $1) as outbox`,
        [orgId],
      );
      if (row === undefined) throw new Error("no counts");
      return {
        ...row,
        held: await balance("vault_holdings", { destinationId }),
        owed: await balance("customer_liability", { customerId: customer.id }),
      };
    };
    const kill = async () => {
      const exited = new Promise<unknown>((done) => indexer.once("exit", (_code, signal) => done(signal)));
      indexer.kill("SIGKILL");
      expect(await exited).toBe("SIGKILL");
    };
    const before = await books();

    // Every amount is different, so a lost, repeated or changed payment cannot hide in a sum.
    const amounts = Array.from({ length: 12 }, (_, n) => 1_000_000n + BigInt(n));
    let sent = 0;
    const paying = (async () => {
      for (const amount of amounts) {
        await payTo(encodedAddress, amount);
        sent += 1;
      }
    })();
    paying.catch(() => undefined); // awaited below
    const pendingAtKill: number[] = [];
    for (let round = 0; round < 3; round++) {
      // The moment a new event is stored: the indexer is between storing and booking it, or right after.
      const { events } = await books();
      const deadline = Date.now() + 30_000;
      while (Date.now() < deadline && (await books()).events === events) await sleep(2);
      await kill();
      const pending = await one<{ n: number }>(
        "select count(*)::int as n from chain_events where processing_status = 'pending'",
      );
      pendingAtKill.push(pending?.n ?? 0);
      // At least one payment arrives while nobody is reading.
      const missed = sent + 1;
      await waitFor("a payment during the outage", async () => (sent >= missed ? true : undefined), 30_000);
      await startIndexer();
    }
    await paying;
    const total = amounts.reduce((sum, amount) => sum + amount, 0n);
    const { value: after } = await waitFor(
      "every payment to be booked",
      async () => {
        const now = await books();
        return now.deposits >= before.deposits + amounts.length ? now : undefined;
      },
      30_000,
    );
    report(`killed 3 times during ${amounts.length} payments; stored but not yet booked at the kill: ${pendingAtKill}`);
    const booked = await admin.query<{ amount: string }>(
      "select amount::text from deposits where customer_id = $1 and amount between 1000000 and 1000011 order by amount",
      [customer.id],
    );
    expect(booked.rows.map((row) => row.amount)).toEqual(amounts.map(String));
    expect(after).toEqual({
      events: before.events + amounts.length,
      deposits: before.deposits + amounts.length,
      entries: before.entries + amounts.length,
      postings: before.postings + 2 * amounts.length,
      outbox: before.outbox + amounts.length,
      held: before.held + total,
      owed: before.owed - total,
    });

    // The same ledgers once more, asked for with the operators' command: nothing changes.
    const range = await one<{ from: number; to: number }>(
      'select min(ledger)::int as "from", max(ledger)::int as "to" from chain_events',
    );
    await run(
      "node",
      [
        resolve(repoRoot, "packages/db/dist/cli/replay.js"),
        ...["--network", "local", "--from", String(range?.from), "--to", String(range?.to)],
        ...["--requested-by", newUuid(), "--actor", "ops@example.test", "--reason", "end-to-end check"],
      ],
      { env: { PATH: process.env["PATH"], DATABASE_URL_SYSTEM: database.urls.system } },
    );
    await waitFor(
      "the replay",
      async () => {
        const replay = await one<{ status: string }>("select status from replay_requests");
        return replay?.status === "completed" ? true : undefined;
      },
      30_000,
    );
    expect(await books()).toEqual(after);

    // One webhook for each event, although its producer died three times.
    await waitFor("their webhooks", async () => (received.length >= after.outbox ? true : undefined), 30_000);
    const ids = received.map((webhook) => String(webhook.headers["webhook-id"]));
    expect(ids).toHaveLength(after.outbox);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it("shuts down cleanly on SIGTERM", async () => {
    // The worker first, so that its short-lived transaction locks cannot show up in the
    // advisory-lock check below.
    const workerExited = new Promise<string>((done) =>
      worker.once("exit", (code, signal) => done(signal ?? `code ${code}`)),
    );
    worker.kill("SIGTERM");
    expect(await Promise.race([workerExited, sleep(15_000).then(() => "still running after 15 s")])).toMatch(
      /^(SIGTERM|code 0)$/,
    );
    expect(workerLogs.join("")).not.toMatch(/"level":"(error|fatal)"/);
    expect(workerLogs.join("")).not.toContain(webhookSecret);

    // NestJS runs its shutdown hooks, then re-raises the signal: the exit is "by SIGTERM", after a
    // clean shutdown that the log records.
    const exited = new Promise<string>((done) =>
      indexer.once("exit", (code, signal) => done(signal ?? `code ${code}`)),
    );
    indexer.kill("SIGTERM");
    expect(await Promise.race([exited, sleep(15_000).then(() => "still running after 15 s")])).toMatch(
      /^(SIGTERM|code 0)$/,
    );
    const log = logs.join("");
    expect(log).toContain("processor lease released");
    expect(log).toContain("stream manager stopped");
    expect(logs.join("")).not.toMatch(/"level":"(error|fatal)"/);
    // Leases released: no advisory lock is left behind by the indexer's connections.
    const locks = await one<{ n: number }>("select count(*)::int as n from pg_locks where locktype = 'advisory'");
    expect(locks?.n).toBe(0);
  });
});
