// End to end on a real local Stellar network (plan P4-T11): the built indexer runs as its own
// process against a throwaway PostgreSQL and the quickstart RPC, exactly as deployed.
//
//   deploy the vault (the real `stellar:deploy-vault` CLI) → register it with two customers →
//   start `node dist/main.js` → customers pay SAC transfers to their W addresses → each is a
//   credited deposit within 10 s → an unknown W address and the plain C address are unmatched →
//   the operator withdraws → an outflow with its ledger entry within 10 s → the ledger equals the
//   vault's on-chain balance → SIGTERM releases everything and exits cleanly.
//
// Needs the local network (`pnpm dev:infra`), Docker, stellar-cli and the release Wasm. Run with
// `pnpm test:chain` (CI job "Chain integration (local network)"). Play money only.
import { type ChildProcess, execFile, spawn } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import { STELLAR_PASSPHRASES } from "@centrava/core/env";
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
        `timed out after ${timeoutMs} ms waiting for ${what}\n--- indexer log ---\n${logs.slice(-40).join("")}`,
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

  // The indexer, as deployed: the built app in its own process.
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
}, 600_000);

afterAll(async () => {
  if (indexer !== undefined && indexer.exitCode === null) {
    indexer.kill("SIGKILL");
  }
  await admin?.end();
  await database?.stop();
  if (configHome !== "") await rm(configHome, { recursive: true, force: true });
});

// ---------------------------------------------------------------- the end-to-end checks

describe("indexer end to end on the local network (P4-T11)", () => {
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

  it("reports it in metrics and readiness, and shuts down cleanly on SIGTERM", async () => {
    const metrics = await (await fetch(`${indexerUrl}/metrics`)).text();
    expect(metrics).toMatch(/centrava_deposits_total\{[^}]*attribution="attributed"[^}]*\} 2\b/);
    expect(metrics).toMatch(/centrava_deposits_total\{[^}]*attribution="unmatched"[^}]*\} 2\b/);
    expect(metrics).toMatch(/centrava_indexer_leases_held\{[^}]*lease="processor"[^}]*\} 1\b/);
    expect((await fetch(`${indexerUrl}/readyz`)).status).toBe(200);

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
