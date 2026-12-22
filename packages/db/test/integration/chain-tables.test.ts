// Indexer, deposit and outflow tables (P2-T04): evidence, idempotency, attribution rules, privileges.
import { readFileSync } from "node:fs";
import { newUuid, type RawAmount, rawAmount } from "@centrava/core";
import { and, eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { runMigrations } from "../../src/migrate.js";
import * as schema from "../../src/schema/index.js";
import {
  type AppDatabase,
  createAppDatabase,
  createSystemDatabase,
  type SystemDatabase,
  type TenantPrincipal,
  type Tx,
} from "../../src/tenant.js";
import { CHECK, DENIED, expectPgError, FOREIGN_KEY, UNIQUE } from "../support/errors.js";
import { entryRow, insertAccounts, insertEntry } from "../support/ledger.js";
import { startTestDatabase, type TestDatabase } from "../support/postgres.js";
import {
  addressRow,
  createTenantData,
  customerRow,
  destinationRow,
  fakeAddress,
  insertAsset,
  insertOrganization,
  type TenantData,
} from "../support/tenants.js";

const {
  chainEvents,
  customers,
  depositAddresses,
  deposits,
  destinations,
  indexerStreams,
  ledgerAccounts,
  outflows,
  replayRequests,
} = schema;

type Insert<T extends { $inferInsert: unknown }> = Partial<T["$inferInsert"]>;

const A: TenantPrincipal = { orgId: newUuid(), environment: "testnet" };
const A_MAINNET: TenantPrincipal = { orgId: A.orgId, environment: "mainnet" };
const B: TenantPrincipal = { orgId: newUuid(), environment: "testnet" };
const XLM = newUuid();
const XLM_MAINNET = newUuid();
/** Verified, but on nobody's allow-list. */
const NOT_ALLOWED = newUuid();
const STREAM = newUuid();
const STREAM_MAINNET = newUuid();
const I128_MAX = rawAmount(2n ** 127n - 1n);

let database: TestDatabase;
let app: AppDatabase;
let system: SystemDatabase;
let a: TenantData;
let aMainnet: TenantData;
let b: TenantData;

/** One posted journal entry per tenant, for deposits and outflows to point at. */
const entryIds = new Map<TenantPrincipal, string>();

let sequence = 0;
function eventRow(overrides: Insert<typeof chainEvents> = {}) {
  sequence += 1;
  return {
    id: newUuid(),
    network: "stellar:testnet",
    streamId: STREAM,
    eventId: `${String(sequence).padStart(19, "0")}-0000000000`,
    ledger: 100 + sequence,
    ledgerClosedAt: new Date("2026-12-15T18:49:38.123Z"),
    txHash: sequence.toString(16).padStart(64, "0"),
    operationIndex: 0,
    eventIndex: 0,
    contractId: fakeAddress("C"),
    eventType: "contract",
    topicsXdr: ["AAAADwAAAAh0cmFuc2Zlcg=="],
    valueXdr: "AAAACgAAAAAAAAAAAAAAAAAAAAE=",
    ...overrides,
  } satisfies typeof chainEvents.$inferInsert;
}

type EventRow = ReturnType<typeof eventRow>;

function movementRow(tenant: TenantPrincipal, data: TenantData, event: EventRow) {
  return {
    id: newUuid(),
    ...tenant,
    network: event.network,
    destinationId: data.destination.id,
    chainEventId: event.id,
    txHash: event.txHash,
    operationIndex: event.operationIndex,
    eventIndex: event.eventIndex,
    ledgerSeq: event.ledger,
    ledgerClosedAt: event.ledgerClosedAt,
    assetId: tenant.environment === "mainnet" ? XLM_MAINNET : XLM,
    amount: rawAmount(10_000_000n),
    chainStatus: "confirmed",
    postingStatus: "posted",
    journalEntryId: entryIds.get(tenant) ?? null,
    decoderVersion: 1,
  } as const;
}

/** A credited deposit to the tenant's deposit address. */
function depositRow(
  tenant: TenantPrincipal,
  data: TenantData,
  event: EventRow,
  overrides: Insert<typeof deposits> = {},
) {
  return {
    ...movementRow(tenant, data, event),
    depositAddressId: data.address.id,
    customerId: data.customer.id,
    fromAddress: fakeAddress("G"),
    toAddress: data.destination.address,
    routingKind: "u64",
    routingValue: data.address.routingId.toString(),
    attributionStatus: "attributed",
    ...overrides,
  } satisfies typeof deposits.$inferInsert;
}

function outflowRow(
  tenant: TenantPrincipal,
  data: TenantData,
  event: EventRow,
  overrides: Insert<typeof outflows> = {},
) {
  return {
    ...movementRow(tenant, data, event),
    fromAddress: data.destination.address,
    toAddress: fakeAddress("G"),
    ...overrides,
  } satisfies typeof outflows.$inferInsert;
}

/** Stores an event, then a deposit made from it. */
async function insertDeposit(tenant: TenantPrincipal, data: TenantData, overrides: Insert<typeof deposits> = {}) {
  const event = eventRow(
    tenant.environment === "mainnet" ? { network: "stellar:mainnet", streamId: STREAM_MAINNET } : {},
  );
  const deposit = depositRow(tenant, data, event, overrides);
  await system.systemTx(async (tx) => {
    await tx.insert(chainEvents).values(event);
    await tx.insert(deposits).values(deposit);
  });
  return { event, deposit };
}

async function insertOutflow(tenant: TenantPrincipal, data: TenantData, overrides: Insert<typeof outflows> = {}) {
  const event = eventRow();
  const outflow = outflowRow(tenant, data, event, overrides);
  await system.systemTx(async (tx) => {
    await tx.insert(chainEvents).values(event);
    await tx.insert(outflows).values(outflow);
  });
  return { event, outflow };
}

beforeAll(async () => {
  database = await startTestDatabase();
  await runMigrations(database.urls.owner);
  app = createAppDatabase({ url: database.urls.app, applicationName: "test-api", max: 3 });
  system = createSystemDatabase({ url: database.urls.system, applicationName: "test-worker" });
  await insertOrganization(database, A.orgId, "org-a");
  await insertOrganization(database, B.orgId, "org-b");
  const native = { kind: "sac_native", code: "XLM", verified: true } as const;
  await insertAsset(database, { id: XLM, network: "stellar:testnet", ...native });
  await insertAsset(database, { id: XLM_MAINNET, network: "stellar:mainnet", ...native });
  await insertAsset(database, {
    id: NOT_ALLOWED,
    network: "stellar:testnet",
    kind: "sac_classic",
    code: "USDC",
    issuer: fakeAddress("G"),
    verified: true,
  });
  a = await createTenantData(app, A, XLM);
  aMainnet = await createTenantData(app, A_MAINNET, XLM_MAINNET);
  b = await createTenantData(app, B, XLM);
  for (const [tenant, data, asset] of [
    [A, a, XLM],
    [A_MAINNET, aMainnet, XLM_MAINNET],
    [B, b, XLM],
  ] as const) {
    const entry = entryRow(tenant);
    await system.systemTx(async (tx) => {
      const accounts = await insertAccounts(tx, tenant, data, asset);
      await insertEntry(tx, entry, asset, [
        [accounts.vault, 1n],
        [accounts.customer, -1n],
      ]);
    });
    entryIds.set(tenant, entry.id);
  }
  await system.systemTx((tx) =>
    tx.insert(indexerStreams).values([
      { id: STREAM, network: "stellar:testnet", source: "rpc_events", destinationGroup: 0 },
      { id: STREAM_MAINNET, network: "stellar:mainnet", source: "rpc_events", destinationGroup: 0 },
    ]),
  );
});

afterAll(async () => {
  await app?.close();
  await system?.close();
  await database?.stop();
});

describe("chain events (raw evidence)", () => {
  it("stores the events recorded on testnet in P0 unchanged, and ignores a duplicate page", async () => {
    interface RpcEvent {
      type: "contract";
      ledger: number;
      ledgerClosedAt: string;
      contractId: string;
      id: string;
      operationIndex: number;
      txHash: string;
      topic: string[];
      value: string;
    }
    const fixture = new URL("../../../../spikes/p0-protocol-proof/fixtures/p0-t07-getEvents-raw.json", import.meta.url);
    const recorded = JSON.parse(readFileSync(fixture, "utf8")) as { response: { events: RpcEvent[] } };
    const { events } = recorded.response;
    expect(events.length).toBeGreaterThan(0);
    const page = () =>
      events.map((event) =>
        eventRow({
          eventId: event.id,
          ledger: event.ledger,
          ledgerClosedAt: new Date(event.ledgerClosedAt),
          txHash: event.txHash,
          operationIndex: event.operationIndex,
          eventIndex: Number.parseInt(event.id.split("-")[1] ?? "", 10),
          contractId: event.contractId,
          topicsXdr: event.topic,
          valueXdr: event.value,
        }),
      );
    const ingest = (tx: Tx) => tx.insert(chainEvents).values(page()).onConflictDoNothing();
    expect((await system.systemTx(ingest)).rowCount).toBe(events.length);
    expect((await system.systemTx(ingest)).rowCount).toBe(0);

    for (const event of events) {
      const [row] = await system.systemTx((tx) =>
        tx.select().from(chainEvents).where(eq(chainEvents.eventId, event.id)),
      );
      expect(row).toMatchObject({
        networkEpoch: 1,
        topicsXdr: event.topic,
        valueXdr: event.value,
        contractId: event.contractId,
        txHash: event.txHash,
        processingStatus: "pending",
      });
    }
  });

  it("the event ID is unique per network and epoch, so a reset testnet can reuse it", async () => {
    const event = eventRow();
    await system.systemTx((tx) => tx.insert(chainEvents).values(event));
    await expectPgError(
      system.systemTx((tx) => tx.insert(chainEvents).values({ ...eventRow(), eventId: event.eventId })),
      UNIQUE,
      /chain_events_event_id_unique/,
    );
    const stream = newUuid();
    await system.systemTx(async (tx) => {
      await tx.insert(indexerStreams).values({
        id: stream,
        network: "stellar:testnet",
        networkEpoch: 2,
        source: "rpc_events",
        destinationGroup: 0,
      });
      await tx
        .insert(chainEvents)
        .values({ ...eventRow({ networkEpoch: 2, streamId: stream }), eventId: event.eventId });
    });
  });

  it("must belong to a stream of the same network and epoch", async () => {
    for (const wrong of [{ networkEpoch: 7 }, { network: "stellar:local" }, { streamId: newUuid() }] as const) {
      await expectPgError(
        system.systemTx((tx) => tx.insert(chainEvents).values(eventRow(wrong))),
        FOREIGN_KEY,
        /chain_events_stream_fk/,
      );
    }
  });

  it.each<[string, Insert<typeof chainEvents>, RegExp]>([
    ["a malformed event ID", { eventId: "123-4" }, /event_id_check/],
    ["an upper-case transaction hash", { txHash: "A".repeat(64) }, /tx_hash_check/],
    ["ledger 0", { ledger: 0 }, /position_check/],
    [
      "processed without a decoder version",
      { processingStatus: "processed", processedAt: new Date() },
      /processed_check/,
    ],
  ])("reject %s", async (_name, overrides, constraint) => {
    await expectPgError(
      system.systemTx((tx) => tx.insert(chainEvents).values(eventRow(overrides))),
      CHECK,
      constraint,
    );
  });

  it("TX1 rolls back as one unit: no raw events without the cursor moving", async () => {
    const event = eventRow();
    await expect(
      system.systemTx(async (tx) => {
        await tx.insert(chainEvents).values(event);
        await tx.update(indexerStreams).set({ cursor: "c1", cursorLedger: event.ledger });
        throw new Error("crash before commit");
      }),
    ).rejects.toThrow("crash before commit");
    const state = await system.systemTx(async (tx) => ({
      events: await tx.select().from(chainEvents).where(eq(chainEvents.id, event.id)),
      stream: await tx.select().from(indexerStreams).where(eq(indexerStreams.id, STREAM)),
    }));
    expect(state.events).toEqual([]);
    expect(state.stream[0]?.cursor).toBeNull();
  });
});

describe("indexer streams and replay requests", () => {
  it("allow one live stream per group, and any number of backfills", async () => {
    const stream = { network: "stellar:testnet", source: "rpc_events", destinationGroup: 0 } as const;
    await expectPgError(
      system.systemTx((tx) => tx.insert(indexerStreams).values({ id: newUuid(), ...stream })),
      UNIQUE,
      /indexer_streams_live_unique/,
    );
    await system.systemTx((tx) =>
      tx.insert(indexerStreams).values([
        { id: newUuid(), ...stream, source: "ledger_meta", rangeStart: 1, rangeEnd: 10 },
        { id: newUuid(), ...stream, source: "ledger_meta", rangeStart: 11, rangeEnd: 20 },
      ]),
    );
  });

  it.each<[string, Insert<typeof indexerStreams>, RegExp]>([
    ["half a range", { rangeStart: 5 }, /range_check/],
    ["a reversed range", { rangeStart: 5, rangeEnd: 4 }, /range_check/],
    ["a cursor without its ledger", { cursor: "x" }, /cursor_check/],
  ])("streams reject %s", async (_name, overrides, constraint) => {
    await expectPgError(
      system.systemTx((tx) =>
        tx.insert(indexerStreams).values({
          id: newUuid(),
          network: "stellar:testnet",
          source: "rpc_events",
          destinationGroup: 99,
          ...overrides,
        }),
      ),
      CHECK,
      constraint,
    );
  });

  it("a replay needs a reason and a valid range", async () => {
    const request = {
      id: newUuid(),
      network: "stellar:testnet",
      ledgerFrom: 1,
      ledgerTo: 10,
      requestedBy: newUuid(),
      reason: "decoder fix",
    } as const;
    await system.systemTx((tx) => tx.insert(replayRequests).values(request));
    for (const [overrides, constraint] of [
      [{ reason: "  " }, /reason_check/],
      [{ ledgerTo: 0 }, /range_check/],
      [{ status: "completed" }, /completed_check/],
    ] as const) {
      await expectPgError(
        system.systemTx((tx) => tx.insert(replayRequests).values({ ...request, id: newUuid(), ...overrides })),
        CHECK,
        constraint,
      );
    }
  });
});

describe("idempotency: one event creates one deposit or outflow", () => {
  it("a second insert for the same event and destination is refused, or ignored on conflict", async () => {
    const { event, deposit } = await insertDeposit(A, a);
    await expectPgError(
      system.systemTx((tx) => tx.insert(deposits).values(depositRow(A, a, event))),
      UNIQUE,
      /deposits_(event|chain_event)_unique/,
    );
    const replay = await system.systemTx((tx) =>
      tx
        .insert(deposits)
        .values(depositRow(A, a, event))
        .onConflictDoNothing()
        .returning({ id: deposits.id }),
    );
    expect(replay).toEqual([]);
    const rows = await app.tenantTx(A, (tx) => tx.select().from(deposits).where(eq(deposits.txHash, event.txHash)));
    expect(rows.map((row) => row.id)).toEqual([deposit.id]);
  });

  it("holds for each guard on its own", async () => {
    const { event } = await insertDeposit(A, a);
    const other = eventRow();
    await system.systemTx((tx) => tx.insert(chainEvents).values(other));
    // Same position on chain, but linked to another raw event.
    await expectPgError(
      system.systemTx((tx) => tx.insert(deposits).values(depositRow(A, a, event, { chainEventId: other.id }))),
      UNIQUE,
      /deposits_event_unique/,
    );
    // Same raw event, but a different position.
    await expectPgError(
      system.systemTx((tx) => tx.insert(deposits).values(depositRow(A, a, event, { eventIndex: 9 }))),
      UNIQUE,
      /deposits_chain_event_unique/,
    );
  });

  it("holds for outflows", async () => {
    const { event } = await insertOutflow(A, a);
    await expectPgError(
      system.systemTx((tx) => tx.insert(outflows).values(outflowRow(A, a, event))),
      UNIQUE,
      /outflows_(event|chain_event)_unique/,
    );
  });

  it("holds when 10 workers insert the same deposit at once", async () => {
    const event = eventRow();
    await system.systemTx((tx) => tx.insert(chainEvents).values(event));
    const results = await Promise.all(
      Array.from({ length: 10 }, () =>
        system.systemTx((tx) =>
          tx
            .insert(deposits)
            .values(depositRow(A, a, event))
            .onConflictDoNothing()
            .returning({ id: deposits.id }),
        ),
      ),
    );
    expect(results.flat()).toHaveLength(1);
  });

  it("a transfer between two destinations is an outflow of one and a deposit of the other", async () => {
    const event = eventRow();
    await system.systemTx(async (tx) => {
      await tx.insert(chainEvents).values(event);
      await tx.insert(outflows).values(outflowRow(A, a, event));
      await tx.insert(deposits).values(depositRow(B, b, event));
    });
  });
});

describe("only allow-listed assets can move value (fake-token defence)", () => {
  it("refuses a deposit or outflow of an asset that is not on the destination's allow-list", async () => {
    await expectPgError(insertDeposit(A, a, { assetId: NOT_ALLOWED }), FOREIGN_KEY, /deposits_allowed_asset_fk/);
    await expectPgError(insertOutflow(A, a, { assetId: NOT_ALLOWED }), FOREIGN_KEY, /outflows_allowed_asset_fk/);
  });
});

describe("attribution rules", () => {
  it("refuses a customer who does not own the address that was paid", async () => {
    const other = customerRow(A);
    await app.tenantTx(A, (tx) => tx.insert(customers).values(other));
    await expectPgError(insertDeposit(A, a, { customerId: other.id }), FOREIGN_KEY, /deposits_address_owner_fk/);
  });

  it("refuses an address of another destination", async () => {
    const destination = destinationRow(A);
    const address = addressRow(A, a.customer.id, destination.id);
    await app.tenantTx(A, async (tx) => {
      await tx.insert(destinations).values(destination);
      await tx.insert(depositAddresses).values(address);
    });
    await expectPgError(insertDeposit(A, a, { depositAddressId: address.id }), FOREIGN_KEY, /deposits_address_fk/);
  });

  it("refuses another tenant's customer or destination, and evidence from another network", async () => {
    await expectPgError(
      insertDeposit(A, a, { customerId: b.customer.id, depositAddressId: b.address.id }),
      FOREIGN_KEY,
      /deposits_/,
    );
    await expectPgError(insertDeposit(A, a, { orgId: B.orgId }), FOREIGN_KEY, /deposits_/);
    await expectPgError(insertDeposit(A, a, { environment: "mainnet" }), FOREIGN_KEY, /deposits_/);
    await expectPgError(insertDeposit(A, a, { network: "stellar:mainnet" }), FOREIGN_KEY, /deposits_/);
  });

  const nobody = { customerId: null, depositAddressId: null } as const;
  it.each<[string, () => Insert<typeof deposits>]>([
    ["no routing ID", () => ({ ...nobody, routingKind: "none", routingValue: null, unmatchedReason: "no_routing_id" })],
    // The largest u64 is outside our own range, but it must still be recorded exactly.
    [
      "an unknown routing ID",
      () => ({ ...nobody, routingValue: (2n ** 64n - 1n).toString(), unmatchedReason: "unknown_routing_id" }),
    ],
    ["a disabled address", () => ({ customerId: null, unmatchedReason: "address_disabled" })],
    [
      "an unsupported memo",
      () => ({ ...nobody, routingKind: "text", routingValue: "hello", unmatchedReason: "unsupported_memo_type" }),
    ],
  ])("records an unmatched deposit with %s", async (_name, overrides) => {
    const { deposit } = await insertDeposit(A, a, { attributionStatus: "unmatched", ...overrides() });
    const [row] = await app.tenantTx(A, (tx) => tx.select().from(deposits).where(eq(deposits.id, deposit.id)));
    expect(row).toMatchObject({ customerId: null, routingValue: deposit.routingValue });
  });

  it("records a deposit minted by the issuer (no sender)", async () => {
    await insertDeposit(A, a, { fromAddress: null });
  });

  it.each<[string, Insert<typeof deposits>, RegExp]>([
    ["attributed without a customer", { customerId: null }, /attribution_check/],
    ["attributed without an address", { depositAddressId: null }, /attribution_check/],
    ["attributed with an unmatched reason", { unmatchedReason: "no_routing_id" }, /deposits_/],
    [
      "unmatched but naming a customer",
      { attributionStatus: "unmatched", unmatchedReason: "address_disabled" },
      /attribution_check/,
    ],
    ["unmatched without a reason", { attributionStatus: "unmatched", ...nobody }, /attribution_check/],
    [
      "a reason that contradicts the routing",
      { attributionStatus: "unmatched", ...nobody, unmatchedReason: "no_routing_id" },
      /unmatched_reason_check/,
    ],
    ["a routing kind without a value", { routingValue: null }, /routing_check/],
    ["posted without a journal entry", { journalEntryId: null }, /posted_check/],
    ["not posted but with a journal entry", { postingStatus: "failed" }, /posted_check/],
  ])("refuses a deposit that is %s", async (_name, overrides, constraint) => {
    await expectPgError(insertDeposit(A, a, overrides), CHECK, constraint);
  });

  it("an outflow is classified exactly when it has a classification time", async () => {
    await expectPgError(insertOutflow(A, a, { classificationStatus: "treasury" }), CHECK, /classified_check/);
    await expectPgError(insertOutflow(A, a, { classifiedAt: new Date() }), CHECK, /classified_check/);
  });
});

describe("amounts are exact", () => {
  it.each([1n, 2n ** 53n + 1n, I128_MAX])("%s survives a round trip as a bigint", async (amount) => {
    const { deposit } = await insertDeposit(A, a, { amount: rawAmount(amount) });
    const [row] = await app.tenantTx(A, (tx) =>
      tx.select({ amount: deposits.amount }).from(deposits).where(eq(deposits.id, deposit.id)),
    );
    expect(row?.amount).toBe(amount);
  });

  it.each([0n, -1n, I128_MAX + 1n])("refuses %s", async (amount) => {
    await expectPgError(insertDeposit(A, a, { amount: amount as RawAmount }), CHECK, /deposits_amount_check/);
    await expectPgError(insertOutflow(A, a, { amount: amount as RawAmount }), CHECK, /outflows_amount_check/);
  });
});

describe("link to the journal", () => {
  it("is checked at commit: the deposit may be inserted before its entry", async () => {
    const entry = entryRow(A, { sourceId: newUuid() });
    const event = eventRow();
    await system.systemTx(async (tx) => {
      await tx.insert(chainEvents).values(event);
      await tx.insert(deposits).values(depositRow(A, a, event, { id: entry.sourceId, journalEntryId: entry.id }));
      const [vault, customer] = await tx
        .select({ id: ledgerAccounts.id })
        .from(ledgerAccounts)
        .where(and(eq(ledgerAccounts.orgId, A.orgId), eq(ledgerAccounts.assetId, XLM)))
        .orderBy(ledgerAccounts.type)
        .limit(2);
      if (vault === undefined || customer === undefined) throw new Error("accounts missing");
      await insertEntry(tx, entry, XLM, [
        [vault.id, 10_000_000n],
        [customer.id, -10_000_000n],
      ]);
    });
  });

  it("refuses a deposit or outflow whose entry does not exist or belongs to another tenant", async () => {
    for (const journalEntryId of [newUuid(), entryIds.get(B) ?? ""]) {
      await expectPgError(insertDeposit(A, a, { journalEntryId }), FOREIGN_KEY, /deposits_journal_entry_fk/);
      await expectPgError(insertOutflow(A, a, { journalEntryId }), FOREIGN_KEY, /outflows_journal_entry_fk/);
    }
  });
});

describe("tenant isolation", () => {
  it("each tenant reads only its own deposits and outflows", async () => {
    const own = [await insertDeposit(A, a), await insertDeposit(A_MAINNET, aMainnet), await insertDeposit(B, b)];
    await insertOutflow(A, a);
    await insertOutflow(B, b);
    for (const [i, tenant] of [A, A_MAINNET, B].entries()) {
      const rows = await app.tenantTx(tenant, async (tx) => [
        ...(await tx.select({ id: deposits.id, orgId: deposits.orgId, env: deposits.environment }).from(deposits)),
        ...(await tx.select({ id: outflows.id, orgId: outflows.orgId, env: outflows.environment }).from(outflows)),
      ]);
      expect(rows.map((row) => row.id)).toContain(own[i]?.deposit.id);
      expect(rows.every((row) => row.orgId === tenant.orgId && row.env === tenant.environment)).toBe(true);
    }
  });

  it("the API role has no access to raw events, streams or replays", async () => {
    for (const table of [chainEvents, indexerStreams, replayRequests]) {
      await expectPgError(
        app.tenantTx(A, (tx) => tx.select().from(table)),
        DENIED,
        /permission denied for table/,
      );
    }
  });
});

describe("privileges", () => {
  it("the API can only read deposits and outflows", async () => {
    const event = eventRow();
    await expectPgError(
      app.tenantTx(A, (tx) => tx.insert(deposits).values(depositRow(A, a, event))),
      DENIED,
      /permission denied for table deposits/,
    );
    for (const table of ["deposits", "outflows"]) {
      await expectPgError(
        app.tenantTx(A, (tx) => tx.execute(sql.raw(`update ${table} set reconciliation_status = 'reconciled'`))),
        DENIED,
        /permission denied/,
      );
    }
  });

  it("the system role can move the processing and reconciliation states", async () => {
    const { event, deposit } = await insertDeposit(A, a);
    await system.systemTx(async (tx) => {
      const done = await tx
        .update(chainEvents)
        .set({ processingStatus: "processed", processedAt: new Date(), decoderVersion: 1 })
        .where(and(eq(chainEvents.id, event.id), eq(chainEvents.processingStatus, "pending")));
      const matched = await tx
        .update(deposits)
        .set({ reconciliationStatus: "reconciled" })
        .where(eq(deposits.id, deposit.id));
      const moved = await tx
        .update(indexerStreams)
        .set({ cursor: "c", cursorLedger: event.ledger })
        .where(eq(indexerStreams.id, STREAM));
      expect([done.rowCount, matched.rowCount, moved.rowCount]).toEqual([1, 1, 1]);
    });
  });

  it.each([
    "update chain_events set value_xdr = 'x'",
    "update chain_events set topics_xdr = '{}'",
    "update chain_events set contract_id = 'x'",
    "update deposits set amount = 1",
    "update deposits set customer_id = gen_random_uuid()",
    "update deposits set chain_event_id = gen_random_uuid()",
    "update outflows set amount = 1",
    "update replay_requests set reason = 'x'",
    "delete from chain_events",
    "delete from deposits",
  ])("not even the system role can run: %s", async (statement) => {
    await expectPgError(
      system.systemTx((tx) => tx.execute(sql.raw(statement))),
      DENIED,
      /permission denied for table/,
    );
  });
});
