// The harness of the reliability suite (plan P10-T01): the whole indexer, put together from the same
// parts as the app (stream manager, ingest worker, processor, monitor), on a real PostgreSQL and a
// simulated Stellar RPC (`FakeChain`).
//
// Time runs SPEED times faster: a ledger closes every 100 ms instead of 5 s, and every wait of the
// indexer (polls, backoffs, cool-downs) is shortened by the same factor. So ten minutes of outage
// take twelve seconds, and the proportions between ledgers and waits stay those of production.
//
// The performance suite (P10-T02) uses the same world at the real speed: SIMULATION_SPEED=1.
//
// The harness keeps its own record of every payment it makes. `settled` compares it with the database:
// each payment recorded exactly once, nothing else, and every balance right to the last unit.
import { newUuid } from "@centrava/core";
import {
  createSystemDatabase,
  type NetworkId,
  readIndexerSnapshot,
  runMigrations,
  StreamSupervisor,
  type SystemDatabase,
} from "@centrava/db";
import { startTestDatabase, type TestDatabase } from "@centrava/db/testing";
import { createMetricsRegistry } from "@centrava/observability";
import { muxedContractStrategy } from "@centrava/stellar";
import { FakeChain, FakeChainSource, fakeTransferEvent } from "@centrava/stellar/testing";
import { Keypair, StrKey } from "@stellar/stellar-sdk";
import pg from "pg";
import { expect, vi } from "vitest";
import { databaseIngestStore } from "../../src/ingest/database-store.js";
import { createIngestWorker, type HaltReport } from "../../src/ingest/ingest-worker.js";
import { IndexerMetrics } from "../../src/metrics/indexer-metrics.js";
import { IndexerMonitor } from "../../src/metrics/indexer-monitor.js";
import { instrumentChainSource } from "../../src/metrics/instrument-chain-source.js";
import { createDatabaseProcessor } from "../../src/processor/database-processor.js";
import type { ProcessorEvent } from "../../src/processor/processor-loop.js";
import { databaseStreamStore, StreamManager } from "../../src/streams/stream-manager.js";

export const NETWORK: NetworkId = "stellar:local";
export const SPEED = Number(process.env["SIMULATION_SPEED"] ?? 50);
/** Milliseconds of the test for this many seconds of the simulated world. */
export const simulated = (seconds: number): number => (seconds * 1_000) / SPEED;
export const LEDGER_MS = simulated(5);

export const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));
const fastSleep = (ms: number): Promise<void> => sleep(ms / SPEED);
/** The address and ID of a vault that Centrava does not know yet. */
export const newVault = (): Vault => ({ id: newUuid(), address: contract() });
const contract = () => StrKey.encodeContract(Keypair.random().rawPublicKey());
const account = () => Keypair.random().publicKey();

/** What a scenario measured, for the log of the nightly run. */
export const report = (line: string): void => void process.stdout.write(`  measured: ${line}\n`);

/** One database server for a test file; every scenario gets its own copy of the migrated database. */
export class Server {
  readonly #database: TestDatabase;
  readonly #maintenance: pg.Client;
  #copies = 0;

  private constructor(database: TestDatabase, maintenance: pg.Client) {
    this.#database = database;
    this.#maintenance = maintenance;
  }

  static async start(): Promise<Server> {
    const database = await startTestDatabase();
    await runMigrations(database.urls.owner);
    const maintenance = new pg.Client({ connectionString: withDatabase(database.urls.superuser, "postgres") });
    await maintenance.connect();
    return new Server(database, maintenance);
  }

  async stop(): Promise<void> {
    await this.#maintenance.end();
    await this.#database.stop();
  }

  async world(options: { latestLedger?: number } = {}): Promise<World> {
    const name = `reliability_${++this.#copies}`;
    await this.#maintenance.query(`create database ${name} template centrava owner centrava_owner`);
    await this.#maintenance.query(`grant connect on database ${name} to centrava_system`);
    const world = new World(
      name,
      withDatabase(this.#database.urls.system, name),
      new pg.Pool({ connectionString: withDatabase(this.#database.urls.superuser, name), max: 2 }),
      this.#maintenance,
      new FakeChain({ latestLedger: options.latestLedger ?? 200_000, sleep: fastSleep }),
    );
    await world.setUp();
    return world;
  }
}

function withDatabase(url: string, name: string): string {
  const changed = new URL(url);
  changed.pathname = `/${name}`;
  return changed.toString();
}

export interface Vault {
  readonly id: string;
  readonly address: string;
}

interface Payment {
  readonly kind: "deposit" | "outflow";
  readonly vault: Vault;
  readonly amount: bigint;
  /** Index of the customer it belongs to; null when nobody can be named. */
  readonly customer: 0 | 1 | null;
}

/** One business with a vault and two customers, its chain, and what happened on that chain. */
export class World {
  readonly orgId = newUuid();
  readonly asset = { id: newUuid(), contractId: contract(), issuer: account() };
  readonly customers = [
    { id: newUuid(), routingId: 1_001n },
    { id: newUuid(), routingId: 9_223_372_036_854_775_807n }, // the largest one Centrava hands out
  ] as const;
  readonly payer = account();
  readonly payments = new Map<string, Payment>();
  vault: Vault = { id: "", address: "" };

  #sequence = 0;
  #traffic: NodeJS.Timeout | undefined;
  readonly #indexers: Indexer[] = [];

  constructor(
    readonly databaseName: string,
    readonly systemUrl: string,
    readonly admin: pg.Pool,
    readonly maintenance: pg.Client,
    readonly chain: FakeChain,
  ) {
    // Connections are killed on purpose in some scenarios.
    admin.on("error", () => undefined);
  }

  async setUp(): Promise<void> {
    await this.admin.query(
      `insert into assets (id, network, contract_id, kind, code, issuer, decimals, display_symbol, display_name, verified)
       values ($1, $2, $3, 'sac_classic', 'USDC', $4, 7, 'USDC', 'USDC', true)`,
      [this.asset.id, NETWORK, this.asset.contractId, this.asset.issuer],
    );
    await this.admin.query("insert into organizations (id, name, slug) values ($1, 'Acme', 'acme')", [this.orgId]);
    for (const { id } of this.customers) {
      await this.admin.query(
        "insert into customers (id, org_id, environment, external_ref) values ($1, $2, 'testnet', $3)",
        [id, this.orgId, `customer-${id}`],
      );
    }
    this.vault = await this.registerVault();
  }

  /** A vault that accepts the asset, with a deposit address for each customer. */
  async registerVault(vault: Vault = newVault(), watchFromLedger = this.chain.latestLedger): Promise<Vault> {
    const client = await this.admin.connect();
    try {
      await client.query("begin"); // all at once, as the API does: the indexer never sees half a vault
      await client.query(
        `insert into destinations (id, org_id, environment, network, kind, address, label, watch_from_ledger)
         values ($1, $2, 'testnet', $3, 'vault_contract', $4, 'Vault', $5)`,
        [vault.id, this.orgId, NETWORK, vault.address, watchFromLedger],
      );
      await client.query(
        `insert into destination_assets (org_id, environment, destination_id, asset_id, network)
         values ($1, 'testnet', $2, $3, $4)`,
        [this.orgId, vault.id, this.asset.id, NETWORK],
      );
      for (const customer of this.customers) {
        await client.query(
          `insert into deposit_addresses
             (id, org_id, environment, customer_id, destination_id, strategy, routing_id, encoded_address, encoding_version)
           values ($1, $2, 'testnet', $3, $4, 'stellar.muxed_contract', $5, $6, 1)`,
          [
            newUuid(),
            this.orgId,
            customer.id,
            vault.id,
            customer.routingId.toString(),
            muxedContractStrategy.encode({ kind: "vault_contract", address: vault.address }, customer.routingId)
              .encodedAddress,
          ],
        );
      }
      await client.query("commit");
    } finally {
      client.release();
    }
    return vault;
  }

  /** Mostly deposits; every 5th cannot be attributed and every 7th is money leaving. */
  payment(ledger: number, tx = 1, vault: Vault = this.vault) {
    const n = ++this.#sequence;
    const amount = 1_000_000_000n + BigInt(n); // every amount is different, so a mix-up shows
    const outgoing = n % 7 === 0;
    const customer = n % 5 === 0 || outgoing ? null : n % 2 === 0 ? 0 : 1;
    const event = fakeTransferEvent({
      ledger,
      tx,
      contractId: this.asset.contractId,
      from: outgoing ? vault.address : this.payer,
      to: outgoing ? this.payer : vault.address,
      amount,
      sep11Asset: `USDC:${this.asset.issuer}`,
      ...(customer === null ? {} : { routingId: this.customers[customer].routingId }),
    });
    this.payments.set(event.eventId, { kind: outgoing ? "outflow" : "deposit", vault, amount, customer });
    return event;
  }

  /** One ledger closes with one payment in it. */
  closeLedger(vault: Vault = this.vault): void {
    this.chain.closeLedgers().addEvents(this.payment(this.chain.latestLedger, 1, vault));
  }

  /** A ledger closes every 5 simulated seconds until `stopTraffic`. */
  startTraffic(onLedger?: () => void): void {
    this.#traffic = setInterval(() => {
      this.closeLedger();
      onLedger?.();
    }, LEDGER_MS);
  }

  stopTraffic(): void {
    clearInterval(this.#traffic);
  }

  async indexer(options: IndexerOptions = {}): Promise<Indexer> {
    const indexer = new Indexer(this, options);
    this.#indexers.push(indexer);
    await indexer.start();
    return indexer;
  }

  /** Ends every connection of the indexer, as a database restart or a network cut does. */
  async killConnections(share = 1): Promise<number> {
    const { rowCount } = await this.maintenance.query(
      `select pg_terminate_backend(pid) from pg_stat_activity
       where datname = $1 and usename = 'centrava_system' and random() < $2`,
      [this.databaseName, share],
    );
    return rowCount ?? 0;
  }

  /** The database refuses every connection (and drops the open ones) until it is allowed again. */
  async databaseAvailable(available: boolean): Promise<void> {
    await this.maintenance.query(`alter database ${this.databaseName} allow_connections ${available}`);
    if (!available) await this.killConnections();
  }

  async rows<T extends pg.QueryResultRow>(sql: string, values: unknown[] = []): Promise<T[]> {
    return (await this.admin.query<T>(sql, values)).rows;
  }

  async stream(): Promise<{ status: string; cursor: string | null; cursorLedger: number | null }> {
    const [row] = await this.rows<{ status: string; cursor: string | null; cursorLedger: number | null }>(
      `select status, cursor, cursor_ledger as "cursorLedger" from indexer_streams where destination_group = 0`,
    );
    if (row === undefined) throw new Error("no stream");
    return row;
  }

  async pending(): Promise<number> {
    const [row] = await this.rows<{ n: number }>(
      "select count(*)::int as n from chain_events where processing_status = 'pending'",
    );
    return row?.n ?? -1;
  }

  /** Waits until everything on the chain is read and processed. */
  async caughtUp(withinMs = 20_000): Promise<void> {
    await vi.waitFor(
      async () => {
        expect((await this.stream()).cursorLedger).toBe(this.chain.latestLedger);
        expect(await this.pending()).toBe(0);
      },
      { timeout: withinMs, interval: 50 },
    );
  }

  /** Everything read, processed and exactly right. */
  async settled(withinMs = 20_000): Promise<void> {
    await this.caughtUp(withinMs);
    await this.expectExact();
  }

  /** The database against the harness's own record of the chain. */
  async expectExact(): Promise<void> {
    // 1. Each payment once, with its amount and customer; nothing missing, nothing extra.
    const recorded = await this.rows<{
      eventId: string;
      kind: string;
      vault: string;
      amount: string;
      customer: string | null;
    }>(
      `select e.event_id as "eventId", 'deposit' as kind, m.destination_id as vault, m.amount::text, m.customer_id as customer
         from deposits m join chain_events e on e.id = m.chain_event_id
       union all
       select e.event_id, 'outflow', m.destination_id, m.amount::text, null
         from outflows m join chain_events e on e.id = m.chain_event_id
       order by 1`,
    );
    const expected = [...this.payments.entries()]
      .sort(([a], [b]) => (a < b ? -1 : 1))
      .map(([eventId, p]) => ({
        eventId,
        kind: p.kind,
        vault: p.vault.id,
        amount: p.amount.toString(),
        customer: p.customer === null ? null : this.customers[p.customer].id,
      }));
    expect(recorded.length).toBe(expected.length);
    expect(recorded).toEqual(expected);

    // Trouble with the RPC or the database is never held against a payment: none came nearer to "failed".
    expect(await this.rows("select count(*)::int as n from chain_events where attempts > 0")).toEqual([{ n: 0 }]);

    // 2. One balanced journal entry for each.
    const [entries] = await this.rows<{ entries: number; unbalanced: number }>(
      `select count(*)::int as entries, count(*) filter (where total <> 0)::int as unbalanced
       from (select e.id, coalesce(sum(p.amount), 1) as total
             from journal_entries e left join ledger_postings p on p.journal_entry_id = e.id group by e.id) t`,
    );
    expect(entries).toEqual({ entries: expected.length, unbalanced: 0 });

    // 3. The balances: what each vault holds and what each customer is owed.
    const balances = await this.rows<{ owner: string; total: string }>(
      `select coalesce(a.customer_id, a.destination_id)::text as owner, sum(p.amount)::text as total
       from ledger_accounts a join ledger_postings p on p.account_id = a.id
       where a.type in ('customer_liability', 'vault_holdings') group by 1`,
    );
    const model = new Map<string, bigint>();
    const add = (owner: string, amount: bigint) => model.set(owner, (model.get(owner) ?? 0n) + amount);
    for (const p of this.payments.values()) {
      add(p.vault.id, p.kind === "deposit" ? p.amount : -p.amount);
      if (p.customer !== null) add(this.customers[p.customer].id, -p.amount); // a liability is a credit
    }
    expect(new Map(balances.map((b) => [b.owner, BigInt(b.total)]))).toEqual(model);
  }

  async close(): Promise<void> {
    this.stopTraffic();
    this.chain.goDown(null);
    await this.databaseAvailable(true);
    await Promise.all(this.#indexers.map((indexer) => indexer.stop()));
    await this.admin.end();
    await this.maintenance.query(`drop database ${this.databaseName} with (force)`);
  }
}

export interface IndexerOptions {
  /** Without it the events are stored and wait in the queue. */
  readonly processor?: boolean;
  readonly pageLimit?: number;
}

/** One running indexer process: the wiring of StreamsModule, with the shortened waits. */
export class Indexer {
  readonly halts: HaltReport[] = [];
  readonly processorEvents: ProcessorEvent[] = [];
  /** Messages of the stream manager, for example "stream worker failed; retrying later". */
  readonly warnings: string[] = [];
  readonly monitor: IndexerMonitor;
  readonly processor: ReturnType<typeof createDatabaseProcessor>;
  readonly #registry = createMetricsRegistry("indexer");
  readonly #database: SystemDatabase;
  readonly #manager: StreamManager;
  readonly #withProcessor: boolean;
  #stopped: Promise<void> | undefined;

  constructor(world: World, options: IndexerOptions) {
    const metrics = new IndexerMetrics(this.#registry, NETWORK);
    const source = instrumentChainSource(
      new FakeChainSource(world.chain, { network: NETWORK, retry: { sleep: fastSleep } }),
      (method, seconds, outcome) => metrics.observeRpc(method, seconds, outcome),
    );
    const database = createSystemDatabase({
      url: world.systemUrl,
      applicationName: "centrava-indexer",
      onPoolError: () => undefined, // killed on purpose
    });
    this.#database = database;
    this.#withProcessor = options.processor ?? true;
    this.#manager = new StreamManager({
      network: NETWORK,
      databaseUrl: world.systemUrl,
      streams: databaseStreamStore(database, NETWORK),
      createSupervisor: (supervisor) => new StreamSupervisor({ ...supervisor, retryAfterFailureMs: simulated(30) }),
      pollIntervalMs: simulated(10),
      assignIntervalMs: simulated(5),
      renewIntervalMs: simulated(5),
      worker: createIngestWorker({
        source,
        store: databaseIngestStore(database),
        pollIntervalMs: simulated(2),
        ...(options.pageLimit === undefined ? {} : { pageLimit: options.pageLimit }),
        onHalt: (report) => this.halts.push(report),
      }),
      log: {
        info: () => undefined,
        warn: (message) => this.warnings.push(message),
        error: (message) => this.warnings.push(message),
      },
    });
    this.processor = createDatabaseProcessor({
      database,
      network: NETWORK,
      databaseUrl: world.systemUrl,
      onEvent: (event) => {
        this.processorEvents.push(event);
        if (event.type === "batch") metrics.recordBatch(event.result);
      },
      overrides: {
        pollIntervalMs: simulated(1),
        leaseRetryMs: simulated(10),
        retryBaseMs: simulated(1),
        retryMaxMs: simulated(30),
      },
    });
    this.monitor = new IndexerMonitor({
      snapshot: () => readIndexerSnapshot(database, NETWORK),
      chainHealth: () => source.health(),
      heldStreamIds: () => this.#manager.heldStreamIds,
      processorHeld: () => this.processor.held,
      metrics,
      intervalMs: simulated(5),
    });
  }

  async start(): Promise<void> {
    await this.#manager.start();
    if (this.#withProcessor) this.processor.start();
    this.monitor.start();
  }

  stop(): Promise<void> {
    this.#stopped ??= (async () => {
      await this.monitor.stop();
      await this.processor.stop();
      await this.#manager.stop();
      await this.#database.close();
    })();
    return this.#stopped;
  }

  get holdsStream(): boolean {
    return this.#manager.heldStreamIds.length > 0;
  }

  /** A metric's current value, as Prometheus would scrape it; undefined when the series is absent. */
  async metric(name: string, labels: Record<string, string> = {}): Promise<number | undefined> {
    const metric = (await this.#registry.getMetricsAsJSON()).find((m) => m.name === `centrava_${name}`);
    return metric?.values.find((v) =>
      Object.entries(labels).every(([key, value]) => (v.labels as Record<string, unknown>)[key] === value),
    )?.value;
  }

  readonly lag = () => this.metric("indexer_lag_ledgers", { stream: "0" });
  readonly up = (dependency: "rpc" | "database") => this.metric("indexer_dependency_up", { dependency });
}
