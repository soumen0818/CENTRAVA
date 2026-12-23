// Property test for the indexer pipeline (plan P4-T09) against real PostgreSQL. Each run makes a
// random set of unique chain movements, then delivers them the way a real network and a restarting
// indexer can: duplicated, shuffled, split over pages (TX1), processed in small and concurrent
// batches while pages still arrive, with whole-range and per-destination replays in between (TX2).
// Whatever the order, the result must equal a simple model: exactly one deposit or outflow row and
// one journal entry per unique event and destination, the expected account balances, every
// event settled, and no replay divergence. Seeded, so a failure replays exactly:
//   PROPERTY_SEED=<seed> PROPERTY_RUNS=<n> pnpm --filter @centrava/db test:integration -- processor-property
import { newUuid, type Uuid } from "@centrava/core";
import fc from "fast-check";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { storePage } from "../../src/indexer/ingest.js";
import { ensureLiveStream, type StreamRow } from "../../src/indexer/streams.js";
import { runMigrations } from "../../src/migrate.js";
import {
  type DecodeOutcome,
  type EventDecoder,
  type MovementRouting,
  processPendingEvents,
} from "../../src/processor/process-event.js";
import { requestReplay, runPendingReplays } from "../../src/processor/replay.js";
import * as schema from "../../src/schema/index.js";
import {
  type AppDatabase,
  createAppDatabase,
  createSystemDatabase,
  type SystemDatabase,
  type TenantPrincipal,
} from "../../src/tenant.js";
import { addressRow, customerRow, destinationRow, fakeAddress } from "../factories.js";
import { startTestDatabase, type TestDatabase } from "../support/postgres.js";
import { asOwner, insertOrganization } from "../support/tenants.js";

const { customers, depositAddresses, destinationAssets, destinations } = schema;

const NETWORK = "stellar:testnet" as const;
const KEY = { network: NETWORK, networkEpoch: 1 };
const RUNS = Number(process.env["PROPERTY_RUNS"] ?? 1_000);
const SEED = Number(process.env["PROPERTY_SEED"] ?? 20_261_223);
const USDC = { id: newUuid() as Uuid, contractId: fakeAddress("C") };
const FAKE_TOKEN = fakeAddress("C"); // a look-alike contract on nobody's allow-list
const topic = (address: string) => `topic:${address}`; // stands in for addressTopic (tested in @centrava/stellar)

const TENANT: TenantPrincipal = { orgId: newUuid(), environment: "testnet" };
const OTHER: TenantPrincipal = { orgId: newUuid(), environment: "testnet" };

interface Vault {
  readonly id: Uuid;
  readonly address: string;
  readonly tenant: TenantPrincipal;
  /** A customer with an active deposit address on this vault. */
  readonly customer: { readonly id: Uuid; readonly routingId: bigint };
}

let database: TestDatabase;
let system: SystemDatabase;
let app: AppDatabase;
let admin: pg.Client;
let stream: StreamRow;
let cursor: string | null = null;
let nextLedger = 1_000;
/** V1 and V2 belong to one organization (transfers between them are internal), V3 to another. */
let vaults: readonly [Vault, Vault, Vault];
let disabledRoutingId: bigint;

const outcomes = new Map<string, DecodeOutcome>();
const decoder: EventDecoder = {
  version: 1,
  decode: (raw) => outcomes.get(raw.eventId) ?? { status: "skip", reason: "other_event" },
};

// ---------------------------------------------------------------- the generated scenario

type MovementKind =
  | "deposit_attributed"
  | "deposit_no_routing"
  | "deposit_unknown_id"
  | "deposit_foreign_id"
  | "deposit_disabled_address"
  | "deposit_text_memo"
  | "outflow"
  | "internal_transfer"
  | "cross_org_transfer"
  | "fake_token"
  | "self_transfer"
  | "not_a_payment";

interface MovementSpec {
  readonly kind: MovementKind;
  readonly vault: 0 | 1 | 2;
  readonly amount: bigint;
}

type Step =
  | { readonly type: "none" }
  | { readonly type: "process"; readonly max: number }
  | { readonly type: "process_concurrently"; readonly max: number }
  | { readonly type: "replay_all" }
  | { readonly type: "replay_vault"; readonly vault: 0 | 1 | 2 };

interface Scenario {
  readonly movements: readonly MovementSpec[];
  /** For each movement, how often the chain source delivers it (re-reads after restarts). */
  readonly copies: readonly number[];
  /** Sort keys that shuffle the deliveries. */
  readonly order: readonly number[];
  readonly pageSize: number;
  /** One step after each page. */
  readonly steps: readonly Step[];
  readonly replayAtEnd: boolean;
}

const vaultIndex = fc.constantFrom<0 | 1 | 2>(0, 1, 2);
const scenarioArb: fc.Arbitrary<Scenario> = fc
  .array(
    fc.record({
      kind: fc.constantFrom<MovementKind>(
        "deposit_attributed",
        "deposit_no_routing",
        "deposit_unknown_id",
        "deposit_foreign_id",
        "deposit_disabled_address",
        "deposit_text_memo",
        "outflow",
        "internal_transfer",
        "cross_org_transfer",
        "fake_token",
        "self_transfer",
        "not_a_payment",
      ),
      vault: vaultIndex,
      amount: fc.bigInt({ min: 1n, max: 10n ** 15n }),
    }),
    { minLength: 1, maxLength: 8 },
  )
  .chain((movements) =>
    fc.record({
      movements: fc.constant(movements),
      copies: fc.array(fc.integer({ min: 1, max: 3 }), { minLength: movements.length, maxLength: movements.length }),
      order: fc.array(fc.integer(), { minLength: 24, maxLength: 24 }),
      pageSize: fc.integer({ min: 1, max: 6 }),
      steps: fc.array(
        fc.oneof(
          fc.constant<Step>({ type: "none" }),
          fc.record({ type: fc.constant("process" as const), max: fc.integer({ min: 1, max: 4 }) }),
          fc.record({ type: fc.constant("process_concurrently" as const), max: fc.integer({ min: 1, max: 4 }) }),
          fc.constant<Step>({ type: "replay_all" }),
          fc.record({ type: fc.constant("replay_vault" as const), vault: vaultIndex }),
        ),
        { minLength: 24, maxLength: 24 },
      ),
      replayAtEnd: fc.boolean(),
    }),
  );

// ---------------------------------------------------------------- the model

/** Ledger account of the model: `type:destination-or-customer id`. */
type AccountKey = string;
const holdings = (v: Vault): AccountKey => `vault_holdings:${v.id}`;
const suspense = (v: Vault): AccountKey => `suspense:${v.id}`;
const unclassified = (v: Vault): AccountKey => `unclassified_outflow:${v.id}`;
const liability = (v: Vault): AccountKey => `customer_liability:${v.customer.id}`;

interface Expected {
  /** Per destination: "attributed" or "unmatched". */
  readonly deposits: ReadonlyMap<string, "attributed" | "unmatched">;
  /** Per destination: the entry type of its outflow. */
  readonly outflows: ReadonlyMap<string, "outflow_detected" | "internal_transfer">;
  readonly postings: ReadonlyArray<readonly [AccountKey, bigint]>;
}

interface Built {
  readonly from: string | null;
  readonly to: string | null;
  readonly contractId: string;
  readonly routing: MovementRouting;
  readonly expected: Expected;
}

/** What one movement is on chain, and what Centrava must record for it. */
function build(spec: MovementSpec): Built {
  const v = vaults[spec.vault];
  const a = spec.amount;
  const external = fakeAddress("G");
  const none: MovementRouting = { kind: "none" };
  const nothing: Expected = { deposits: new Map(), outflows: new Map(), postings: [] };
  const unmatched = (routing: MovementRouting): Built => ({
    from: external,
    to: v.address,
    contractId: USDC.contractId,
    routing,
    expected: {
      deposits: new Map([[v.id, "unmatched"]]),
      outflows: new Map(),
      postings: [
        [holdings(v), a],
        [suspense(v), -a],
      ],
    },
  });
  switch (spec.kind) {
    case "deposit_attributed":
      return {
        from: external,
        to: v.address,
        contractId: USDC.contractId,
        routing: { kind: "u64", value: v.customer.routingId },
        expected: {
          deposits: new Map([[v.id, "attributed"]]),
          outflows: new Map(),
          postings: [
            [holdings(v), a],
            [liability(v), -a],
          ],
        },
      };
    case "deposit_no_routing":
      return unmatched(none);
    case "deposit_unknown_id":
      return unmatched({ kind: "u64", value: 2n ** 62n + a });
    case "deposit_foreign_id":
      // Another vault's customer ID: IDs are looked up per destination, so it matches nobody here.
      return unmatched({ kind: "u64", value: vaults[(spec.vault + 1) % 3]?.customer.routingId ?? 0n });
    case "deposit_disabled_address": {
      // The disabled address lives on V1; on other vaults the ID is simply unknown.
      return unmatched({ kind: "u64", value: disabledRoutingId });
    }
    case "deposit_text_memo":
      return unmatched({ kind: "text", value: "invoice 42" });
    case "outflow":
      return {
        from: v.address,
        to: external,
        contractId: USDC.contractId,
        routing: none,
        expected: {
          deposits: new Map(),
          outflows: new Map([[v.id, "outflow_detected"]]),
          postings: [
            [unclassified(v), a],
            [holdings(v), -a],
          ],
        },
      };
    case "internal_transfer": {
      const [from, to] = spec.vault === 1 ? [vaults[1], vaults[0]] : [vaults[0], vaults[1]];
      return {
        from: from.address,
        to: to.address,
        contractId: USDC.contractId,
        routing: none,
        expected: {
          deposits: new Map(),
          outflows: new Map([[from.id, "internal_transfer"]]),
          postings: [
            [holdings(to), a],
            [holdings(from), -a],
          ],
        },
      };
    }
    case "cross_org_transfer": {
      // Between organizations: an outflow for one and a deposit for the other.
      const [from, to] = spec.vault === 2 ? [vaults[2], vaults[0]] : [v, vaults[2]];
      return {
        from: from.address,
        to: to.address,
        contractId: USDC.contractId,
        routing: none,
        expected: {
          deposits: new Map([[to.id, "unmatched"]]),
          outflows: new Map([[from.id, "outflow_detected"]]),
          postings: [
            [unclassified(from), a],
            [holdings(from), -a],
            [holdings(to), a],
            [suspense(to), -a],
          ],
        },
      };
    }
    case "fake_token":
      return { from: external, to: v.address, contractId: FAKE_TOKEN, routing: none, expected: nothing };
    case "self_transfer":
      return { from: v.address, to: v.address, contractId: USDC.contractId, routing: none, expected: nothing };
    case "not_a_payment":
      return { from: external, to: v.address, contractId: USDC.contractId, routing: none, expected: nothing };
  }
}

// ---------------------------------------------------------------- running a scenario

interface UniqueEvent {
  readonly eventId: string;
  readonly ledger: number;
  readonly built: Built;
  readonly page: {
    readonly eventId: string;
    readonly type: string;
    readonly ledger: number;
    readonly ledgerClosedAt: string;
    readonly txHash: string;
    readonly operationIndex: number;
    readonly contractId: string;
    readonly topicsXdr: readonly string[];
    readonly valueXdr: string;
  };
}

const endOf = (ledger: number) => `${((BigInt(ledger) << 32n) | 0xffff_ffffn).toString().padStart(19, "0")}-4294967295`;

function makeEvents(scenario: Scenario): UniqueEvent[] {
  return scenario.movements.map((spec, index) => {
    const ledger = nextLedger + index;
    const toid = BigInt(ledger) << 32n;
    const eventId = `${toid.toString().padStart(19, "0")}-0000000000`;
    const built = build(spec);
    outcomes.set(
      eventId,
      spec.kind === "not_a_payment"
        ? { status: "skip", reason: "not_a_transfer" }
        : {
            status: "ok",
            event: {
              decoderVersion: 1,
              kind: "transfer",
              eventId,
              ledger,
              txHash: newUuid().replaceAll("-", "").padEnd(64, "0"),
              operationIndex: 0,
              contractId: built.contractId,
              from: built.from,
              to: built.to,
              amount: spec.amount,
              routing: built.routing,
            },
          },
    );
    const outcome = outcomes.get(eventId);
    const txHash = outcome?.status === "ok" ? outcome.event.txHash : "f".repeat(64);
    return {
      eventId,
      ledger,
      built,
      page: {
        eventId,
        type: "contract",
        ledger,
        ledgerClosedAt: "2026-12-23T10:00:00Z",
        txHash,
        operationIndex: 0,
        contractId: built.contractId,
        topicsXdr: [built.from, built.to].filter((x): x is string => x !== null).map(topic),
        valueXdr: "AAAACgAAAAAAAAAAAAAAAAAAAAE=",
      },
    };
  });
}

async function replay(from: number, to: number, destinationId?: string): Promise<void> {
  await requestReplay(system, {
    ...KEY,
    ledgerFrom: from,
    ledgerTo: to,
    ...(destinationId === undefined ? {} : { destinationId }),
    requestedBy: newUuid() as Uuid,
    actorLabel: "property test",
    reason: "property test: replay in the middle of processing",
  });
  await runPendingReplays(system, KEY, topic);
}

async function runStep(step: Step, from: number, to: number): Promise<void> {
  switch (step.type) {
    case "none":
      return;
    case "process":
      await processPendingEvents(system, KEY, decoder, { maxEvents: step.max });
      return;
    case "process_concurrently":
      // Two processors at once: SKIP LOCKED hands each event to one of them.
      await Promise.all([
        processPendingEvents(system, KEY, decoder, { maxEvents: step.max }),
        processPendingEvents(system, KEY, decoder, { maxEvents: step.max }),
      ]);
      return;
    case "replay_all":
      return replay(from, to);
    case "replay_vault":
      return replay(from, to, vaults[step.vault].id);
  }
}

async function drain(): Promise<void> {
  const result = await processPendingEvents(system, KEY, decoder, { maxEvents: 10_000 });
  expect(result.idle).toBe(true);
}

/** Every USDC account balance, keyed like the model. */
async function balances(): Promise<Map<AccountKey, bigint>> {
  const { rows } = await admin.query<{ key: string; balance: string }>(
    `select a.type || ':' || coalesce(a.customer_id, a.destination_id)::text as key, sum(p.amount)::text as balance
       from ledger_postings p join ledger_accounts a on a.id = p.account_id
      where p.asset_id = $1
      group by 1`,
    [USDC.id],
  );
  return new Map(rows.map((r) => [r.key, BigInt(r.balance)]));
}

async function runScenario(scenario: Scenario): Promise<void> {
  const events = makeEvents(scenario);
  const from = nextLedger;
  const to = nextLedger + events.length - 1;
  nextLedger = to + 1;
  const before = await balances();
  const entriesBefore = Number((await admin.query("select count(*) from journal_entries")).rows[0].count);

  // Deliveries: each event 1–3 times, shuffled, split into pages with an ever-moving cursor.
  const deliveries = events.flatMap((event, i) => Array.from({ length: scenario.copies[i] ?? 1 }, () => event));
  const shuffled = deliveries
    .map((event, i) => ({ event, key: scenario.order[i % scenario.order.length] ?? 0, i }))
    .sort((x, y) => x.key - y.key || x.i - y.i)
    .map((d) => d.event);
  let stepIndex = 0;
  for (let start = 0; start < shuffled.length; start += scenario.pageSize) {
    const page = shuffled.slice(start, start + scenario.pageSize);
    const cursorLedger = nextLedger++;
    const next = endOf(cursorLedger);
    const stored = await storePage(system, stream, cursor, {
      cursor: next,
      cursorLedger,
      events: page.map((e) => e.page),
    });
    expect(stored.status).toBe("stored");
    cursor = next;
    await runStep(scenario.steps[stepIndex++ % scenario.steps.length] ?? { type: "none" }, from, to);
  }
  await drain();
  if (scenario.replayAtEnd) {
    await replay(from, to);
    await drain();
  }

  // 1. Exactly the expected rows per unique event and destination, each with its own entry.
  const ids = events.map((e) => e.eventId);
  const { rows: rowsFound } = await admin.query<{
    event_id: string;
    kind: "deposit" | "outflow";
    destination_id: string;
    detail: string;
    journal_entry_id: string | null;
  }>(
    `select c.event_id, 'deposit' as kind, d.destination_id, d.attribution_status::text as detail, d.journal_entry_id
       from deposits d join chain_events c on c.id = d.chain_event_id where c.event_id = any($1)
     union all
     select c.event_id, 'outflow', o.destination_id, j.type::text, o.journal_entry_id
       from outflows o join chain_events c on c.id = o.chain_event_id
       left join journal_entries j on j.id = o.journal_entry_id where c.event_id = any($1)`,
    [ids],
  );
  const describeFound = rowsFound.map((r) => `${r.event_id}|${r.kind}|${r.destination_id}|${r.detail}`).sort();
  const describeExpected = events
    .flatMap((e) => [
      ...[...e.built.expected.deposits].map(([dest, status]) => `${e.eventId}|deposit|${dest}|${status}`),
      ...[...e.built.expected.outflows].map(([dest, type]) => `${e.eventId}|outflow|${dest}|${type}`),
    ])
    .sort();
  expect(describeFound).toEqual(describeExpected);
  const entryIds = rowsFound.map((r) => r.journal_entry_id);
  expect(entryIds.every((id) => id !== null)).toBe(true);
  expect(new Set(entryIds).size).toBe(entryIds.length);
  const entriesAfter = Number((await admin.query("select count(*) from journal_entries")).rows[0].count);
  expect(entriesAfter - entriesBefore).toBe(rowsFound.length);

  // 2. Balances moved exactly as the model says, and nothing else moved.
  const after = await balances();
  const expectedDelta = new Map<AccountKey, bigint>();
  for (const event of events) {
    for (const [account, amount] of event.built.expected.postings) {
      expectedDelta.set(account, (expectedDelta.get(account) ?? 0n) + amount);
    }
  }
  for (const account of new Set([...before.keys(), ...after.keys(), ...expectedDelta.keys()])) {
    const delta = (after.get(account) ?? 0n) - (before.get(account) ?? 0n);
    expect({ account, delta }).toEqual({ account, delta: expectedDelta.get(account) ?? 0n });
  }

  // 3. Every event settled once; no divergence; one webhook event per deposit.
  const { rows: statuses } = await admin.query<{ processing_status: string; n: string }>(
    "select processing_status, count(*) as n from chain_events where event_id = any($1) group by 1",
    [ids],
  );
  expect(statuses.every((s) => s.processing_status === "processed" || s.processing_status === "ignored")).toBe(true);
  expect(statuses.reduce((sum, s) => sum + Number(s.n), 0)).toBe(events.length);
  const divergences = await admin.query("select 1 from exceptions where type = 'replay_divergence'");
  expect(divergences.rowCount).toBe(0);
  const { rows: outbox } = await admin.query<{ deposits: string; events: string }>(
    `select count(distinct d.id) as deposits, count(o.id) as events
       from deposits d join chain_events c on c.id = d.chain_event_id
       left join outbox_events o on o.event_key in ('deposit.credited:' || d.id, 'deposit.unmatched:' || d.id)
      where c.event_id = any($1)`,
    [ids],
  );
  expect(outbox[0]?.events).toBe(outbox[0]?.deposits);
}

// ---------------------------------------------------------------- setup

async function vault(tenant: TenantPrincipal): Promise<Vault> {
  const row = destinationRow(tenant, { label: "Vault", watchFromLedger: null });
  const customer = customerRow(tenant);
  const address = addressRow(tenant, customer.id, row.id);
  await app.tenantTx(tenant, async (tx) => {
    await tx.insert(destinations).values(row);
    await tx.insert(destinationAssets).values({ ...tenant, destinationId: row.id, assetId: USDC.id, network: NETWORK });
    await tx.insert(customers).values(customer);
    await tx.insert(depositAddresses).values(address);
  });
  return {
    id: row.id as Uuid,
    address: row.address,
    tenant,
    customer: { id: customer.id as Uuid, routingId: address.routingId },
  };
}

beforeAll(async () => {
  database = await startTestDatabase();
  await runMigrations(database.urls.owner);
  system = createSystemDatabase({ url: database.urls.system, applicationName: "test-property", max: 6 });
  app = createAppDatabase({ url: database.urls.app, applicationName: "test-api", max: 2 });
  admin = new pg.Client({ connectionString: database.urls.superuser });
  await admin.connect();
  await insertOrganization(database, TENANT.orgId, "org-property");
  await insertOrganization(database, OTHER.orgId, "org-property-other");
  await asOwner(
    database,
    `insert into assets (id, network, contract_id, kind, code, issuer, decimals, display_symbol, display_name, verified)
     values ($1, $2, $3, 'sac_classic', 'USDC', $4, 7, 'USDC', 'USDC', true)`,
    [USDC.id, NETWORK, USDC.contractId, fakeAddress("G")],
  );
  vaults = [await vault(TENANT), await vault(TENANT), await vault(OTHER)];
  // A second customer on V1 whose address is disabled: deposits to it stay unmatched.
  const customer = customerRow(TENANT);
  const disabled = addressRow(TENANT, customer.id, vaults[0].id);
  await app.tenantTx(TENANT, async (tx) => {
    await tx.insert(customers).values(customer);
    await tx.insert(depositAddresses).values(disabled);
  });
  await admin.query("update deposit_addresses set status = 'disabled', disabled_at = now() where id = $1", [
    disabled.id,
  ]);
  disabledRoutingId = disabled.routingId;
  stream = await system.systemTx((tx) => ensureLiveStream(tx, { ...KEY, destinationGroup: 0 }));
});

afterAll(async () => {
  await admin?.end();
  await app?.close();
  await system?.close();
  await database?.stop();
});

describe("pipeline property (P4-T09)", () => {
  it(
    `duplicated, reordered and replayed deliveries record each unique event exactly once (${RUNS} seeded runs)`,
    async () => {
      await fc.assert(fc.asyncProperty(scenarioArb, runScenario), { numRuns: RUNS, seed: SEED, endOnFailure: true });
      // Across all runs the books still balance: every posting ever made sums to zero.
      const { rows } = await admin.query<{ total: string | null }>(
        "select sum(amount)::text as total from ledger_postings",
      );
      expect(rows[0]?.total ?? "0").toBe("0");
    },
    30 * 60_000,
  );
});
