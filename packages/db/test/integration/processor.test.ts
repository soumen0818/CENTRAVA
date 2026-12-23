// Stage 2 processor (P4-T05) against real PostgreSQL: every attribution outcome, unsupported assets,
// outflows, internal transfers, clawbacks, decode failures, poison events, replays and chain order.
// The decoder is a stand-in keyed by event ID (the real one lives in @centrava/stellar and has its
// own tests); everything after decoding is the production code path.
import { newUuid, toPublicId, type Uuid } from "@centrava/core";
import { customerLiability, suspense, unclassifiedOutflow, vaultHoldings } from "@centrava/ledger";
import { and, eq, sql } from "drizzle-orm";
import pg from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { PLATFORM_ORGANIZATION_ID } from "../../src/indexer/halt.js";
import { NotificationListener } from "../../src/indexer/notifications.js";
import { advisoryLockKey, StreamLease } from "../../src/indexer/stream-lease.js";
import { ensureLiveStream } from "../../src/indexer/streams.js";
import { balanceOf } from "../../src/ledger.js";
import { runMigrations } from "../../src/migrate.js";
import {
  type DecodeOutcome,
  type EventDecoder,
  processNextEvent,
  processPendingEvents,
  type TokenMovement,
} from "../../src/processor/process-event.js";
import * as schema from "../../src/schema/index.js";
import {
  type AppDatabase,
  createAppDatabase,
  createSystemDatabase,
  type SystemDatabase,
  type TenantPrincipal,
} from "../../src/tenant.js";
import { addressRow, chainEventRow, customerRow, destinationRow, fakeAddress } from "../factories.js";
import { startTestDatabase, type TestDatabase } from "../support/postgres.js";
import { asOwner, insertOrganization } from "../support/tenants.js";

const {
  chainEvents,
  customers,
  depositAddresses,
  deposits,
  destinationAssets,
  destinations,
  exceptions,
  journalEntries,
  outboxEvents,
  outflows,
} = schema;

const NETWORK = "stellar:testnet" as const;
const KEY = { network: NETWORK, networkEpoch: 1 };
const TENANT: TenantPrincipal = { orgId: newUuid(), environment: "testnet" };
const OTHER: TenantPrincipal = { orgId: newUuid(), environment: "testnet" };
const USDC = { id: newUuid() as Uuid, contractId: fakeAddress("C") };
const EURC = { id: newUuid() as Uuid, contractId: fakeAddress("C") };

let database: TestDatabase;
let system: SystemDatabase;
let app: AppDatabase;
let admin: pg.Client;
let streamId: string;

/** The stand-in decoder: what each stored event decodes to. Unknown events are skipped. */
const outcomes = new Map<string, DecodeOutcome>();
const decoder: EventDecoder = {
  version: 1,
  decode: (raw) => outcomes.get(raw.eventId) ?? { status: "skip", reason: "other_event" },
};

interface Vault {
  readonly id: Uuid;
  readonly address: string;
  readonly tenant: TenantPrincipal;
}

/** A vault destination with USDC (and optionally more assets) on its allow-list. */
async function vault(
  tenant: TenantPrincipal = TENANT,
  options: { assets?: Uuid[]; watchFromLedger?: number } = {},
): Promise<Vault> {
  const row = destinationRow(tenant, { label: "Main vault", watchFromLedger: options.watchFromLedger ?? null });
  await app.tenantTx(tenant, async (tx) => {
    await tx.insert(destinations).values(row);
    for (const assetId of options.assets ?? [USDC.id]) {
      await tx.insert(destinationAssets).values({ ...tenant, destinationId: row.id, assetId, network: NETWORK });
    }
  });
  return { id: row.id as Uuid, address: row.address, tenant };
}

/** A customer with a deposit address on the vault. */
async function customerOn(target: Vault) {
  const customer = customerRow(target.tenant);
  const address = addressRow(target.tenant, customer.id, target.id);
  await app.tenantTx(target.tenant, async (tx) => {
    await tx.insert(customers).values(customer);
    await tx.insert(depositAddresses).values(address);
  });
  return { customerId: customer.id as Uuid, addressId: address.id as Uuid, routingId: address.routingId };
}

/** Makes the stand-in decoder return this movement for the row (identity fields from the row). */
function decodesTo(row: ReturnType<typeof chainEventRow>, movement: Partial<TokenMovement>): void {
  outcomes.set(row.eventId, {
    status: "ok",
    event: {
      decoderVersion: 1,
      kind: "transfer",
      from: fakeAddress("G"),
      to: null,
      amount: 10_000_000n,
      routing: { kind: "none" },
      ...movement,
      eventId: row.eventId,
      ledger: row.ledger,
      txHash: row.txHash,
      operationIndex: row.operationIndex,
      contractId: row.contractId,
    },
  });
}

/** Stores a chain event that decodes to the given movement. Returns the stored row. */
async function storeEvent(movement: Partial<TokenMovement> & { contractId?: string }) {
  const row = chainEventRow(streamId, { contractId: movement.contractId ?? USDC.contractId });
  await system.systemTx((tx) => tx.insert(chainEvents).values(row));
  decodesTo(row, movement);
  return row;
}

async function drain() {
  const result = await processPendingEvents(system, KEY, decoder, { maxEvents: 1_000 });
  expect(result.idle).toBe(true);
  return result;
}

async function eventStatus(id: string) {
  const [row] = await system.systemTx((tx) =>
    tx
      .select({
        status: chainEvents.processingStatus,
        attempts: chainEvents.attempts,
        lastError: chainEvents.lastError,
        decoderVersion: chainEvents.decoderVersion,
        processedAt: chainEvents.processedAt,
      })
      .from(chainEvents)
      .where(eq(chainEvents.id, id)),
  );
  return row;
}

const depositsOf = (chainEventId: string) =>
  system.systemTx((tx) => tx.select().from(deposits).where(eq(deposits.chainEventId, chainEventId)));
const outflowsOf = (chainEventId: string) =>
  system.systemTx((tx) => tx.select().from(outflows).where(eq(outflows.chainEventId, chainEventId)));
const outboxFor = (tenant: TenantPrincipal, key: string) =>
  system.systemTx((tx) =>
    tx
      .select()
      .from(outboxEvents)
      .where(and(eq(outboxEvents.orgId, tenant.orgId), eq(outboxEvents.eventKey, key))),
  );
const exceptionsBy = (tenant: TenantPrincipal, dedupeKey: string) =>
  system.systemTx((tx) =>
    tx
      .select()
      .from(exceptions)
      .where(and(eq(exceptions.orgId, tenant.orgId), eq(exceptions.dedupeKey, dedupeKey))),
  );
const balance = (tenant: TenantPrincipal, account: Parameters<typeof balanceOf>[2], assetId: Uuid = USDC.id) =>
  system.systemTx((tx) => balanceOf(tx, tenant, account, assetId));

beforeAll(async () => {
  database = await startTestDatabase();
  await runMigrations(database.urls.owner);
  system = createSystemDatabase({ url: database.urls.system, applicationName: "test-processor", max: 6 });
  app = createAppDatabase({ url: database.urls.app, applicationName: "test-api", max: 2 });
  admin = new pg.Client({ connectionString: database.urls.superuser });
  await admin.connect();
  await insertOrganization(database, TENANT.orgId, "org-processor");
  await insertOrganization(database, OTHER.orgId, "org-processor-other");
  for (const [asset, code] of [
    [USDC, "USDC"],
    [EURC, "EURC"],
  ] as const) {
    await asOwner(
      database,
      `insert into assets (id, network, contract_id, kind, code, issuer, decimals, display_symbol, display_name, verified)
       values ($1, $2, $3, 'sac_classic', $4, $5, 7, $4, $4, true)`,
      [asset.id, NETWORK, asset.contractId, code, fakeAddress("G")],
    );
  }
  const stream = await system.systemTx((tx) => ensureLiveStream(tx, { ...KEY, destinationGroup: 0 }));
  streamId = stream.id;
});

afterAll(async () => {
  await admin?.end();
  await app?.close();
  await system?.close();
  await database?.stop();
});

beforeEach(async () => {
  // Every test starts with an empty queue (earlier tests processed everything they stored).
  const pending = await system.systemTx((tx) =>
    tx.select({ n: sql<number>`count(*)::int` }).from(chainEvents).where(eq(chainEvents.processingStatus, "pending")),
  );
  expect(pending[0]?.n).toBe(0);
});

describe("deposits", () => {
  it("credits an attributed deposit: deposit, balanced entry, outbox event, processed", async () => {
    const target = await vault();
    const customer = await customerOn(target);
    const payer = fakeAddress("G");
    const event = await storeEvent({
      from: payer,
      to: target.address,
      amount: 1_250_000_000n,
      routing: { kind: "u64", value: customer.routingId },
    });

    const result = await processNextEvent(system, KEY, decoder);
    expect(result).toMatchObject({ status: "processed", deposits: 1, outflows: 0, duplicates: 0, exceptions: 0 });

    const [deposit] = await depositsOf(event.id);
    expect(deposit).toMatchObject({
      orgId: TENANT.orgId,
      destinationId: target.id,
      assetId: USDC.id,
      amount: 1_250_000_000n,
      customerId: customer.customerId,
      depositAddressId: customer.addressId,
      fromAddress: payer,
      toAddress: target.address,
      routingKind: "u64",
      routingValue: customer.routingId.toString(),
      attributionStatus: "attributed",
      unmatchedReason: null,
      chainStatus: "confirmed",
      postingStatus: "posted",
      reconciliationStatus: "unreconciled",
      decoderVersion: 1,
      ledgerSeq: event.ledger,
    });
    const [entry] = await system.systemTx((tx) =>
      tx
        .select()
        .from(journalEntries)
        .where(eq(journalEntries.id, deposit?.journalEntryId as string)),
    );
    expect(entry).toMatchObject({ type: "deposit_credit", sourceType: "deposit", sourceId: deposit?.id });
    expect(await balance(TENANT, vaultHoldings(target.id))).toBe(1_250_000_000n);
    expect(await balance(TENANT, customerLiability(customer.customerId))).toBe(-1_250_000_000n);

    const [outbox] = await outboxFor(TENANT, `deposit.credited:${deposit?.id}`);
    expect(outbox).toMatchObject({ type: "deposit.credited", apiVersion: "2026-12-15", environment: "testnet" });
    expect(outbox?.payload).toMatchObject({
      object: {
        id: toPublicId("dep", deposit?.id as Uuid),
        object: "deposit",
        status: "credited",
        customer: toPublicId("cus", customer.customerId),
        destination: toPublicId("dst", target.id),
        deposit_address: toPublicId("addr", customer.addressId),
        asset: { id: toPublicId("ast", USDC.id), symbol: "USDC", contract_id: USDC.contractId, decimals: 7 },
        amount: "1250000000",
        amount_formatted: "125",
        transaction_hash: event.txHash,
        ledger: event.ledger,
        from: payer,
      },
    });
    expect(await eventStatus(event.id)).toMatchObject({ status: "processed", decoderVersion: 1, lastError: null });
    expect((await eventStatus(event.id))?.processedAt).toBeInstanceOf(Date);
  });

  it.each([
    ["no routing ID", { kind: "none" } as const, "no_routing_id", "none", null],
    [
      "an unknown routing ID",
      { kind: "u64", value: 999_999_999_999n } as const,
      "unknown_routing_id",
      "u64",
      "999999999999",
    ],
    [
      "a u64 above the routing ID range",
      { kind: "u64", value: 18_446_744_073_709_551_615n } as const,
      "unknown_routing_id",
      "u64",
      "18446744073709551615",
    ],
    ["a text memo", { kind: "text", value: "user 42" } as const, "unsupported_memo_type", "text", "user 42"],
    [
      "a hash memo",
      { kind: "bytes", hex: "ab".repeat(32) } as const,
      "unsupported_memo_type",
      "bytes",
      "ab".repeat(32),
    ],
  ])(
    "posts a deposit with %s to suspense, with an exception and deposit.unmatched",
    async (_name, routing, reason, kind, value) => {
      const target = await vault();
      const event = await storeEvent({ to: target.address, amount: 50_000_000n, routing });

      expect(await processNextEvent(system, KEY, decoder)).toMatchObject({
        status: "processed",
        deposits: 1,
        exceptions: 1,
      });

      const [deposit] = await depositsOf(event.id);
      expect(deposit).toMatchObject({
        attributionStatus: "unmatched",
        unmatchedReason: reason,
        customerId: null,
        depositAddressId: null,
        routingKind: kind,
        routingValue: value,
        postingStatus: "posted",
      });
      expect(await balance(TENANT, vaultHoldings(target.id))).toBe(50_000_000n);
      expect(await balance(TENANT, suspense(target.id))).toBe(-50_000_000n);
      const [exception] = await exceptionsBy(TENANT, `unmatched_deposit:${deposit?.id}`);
      expect(exception).toMatchObject({
        type: "unmatched_deposit",
        severity: "warning",
        status: "open",
        subjectType: "deposit",
        subjectId: deposit?.id,
      });
      expect(exception?.details).toMatchObject({ reason });
      expect(await outboxFor(TENANT, `deposit.unmatched:${deposit?.id}`)).toHaveLength(1);
      expect(await outboxFor(TENANT, `exception.opened:${exception?.id}`)).toHaveLength(1);
    },
  );

  it("does not credit a disabled deposit address, but records whose it was", async () => {
    const target = await vault();
    const customer = await customerOn(target);
    await admin.query("update deposit_addresses set status = 'disabled', disabled_at = now() where id = $1", [
      customer.addressId,
    ]);
    const event = await storeEvent({ to: target.address, routing: { kind: "u64", value: customer.routingId } });

    await drain();

    const [deposit] = await depositsOf(event.id);
    expect(deposit).toMatchObject({
      attributionStatus: "unmatched",
      unmatchedReason: "address_disabled",
      depositAddressId: customer.addressId,
      customerId: null,
    });
    expect(await balance(TENANT, customerLiability(customer.customerId))).toBe(0n);
    expect(await balance(TENANT, suspense(target.id))).toBe(-10_000_000n);
  });

  it("never matches another destination's routing ID", async () => {
    const mine = await vault();
    const theirs = await vault();
    const customer = await customerOn(theirs);
    const event = await storeEvent({ to: mine.address, routing: { kind: "u64", value: customer.routingId } });

    await drain();

    expect((await depositsOf(event.id))[0]).toMatchObject({ unmatchedReason: "unknown_routing_id", customerId: null });
  });

  it("credits a mint (no sender) like any other inbound payment", async () => {
    const target = await vault();
    const customer = await customerOn(target);
    const event = await storeEvent({
      kind: "mint",
      from: null,
      to: target.address,
      routing: { kind: "u64", value: customer.routingId },
    });

    await drain();

    expect((await depositsOf(event.id))[0]).toMatchObject({ fromAddress: null, attributionStatus: "attributed" });
  });
});

describe("the allow-list (fake-token defence)", () => {
  it("records nothing for an asset that is not allow-listed, and opens one exception per contract", async () => {
    const target = await vault();
    const customer = await customerOn(target);
    // EURC is verified but not on this vault's list; the fake is not in the catalogue at all.
    const fake = fakeAddress("C");
    const first = await storeEvent({ to: target.address, contractId: EURC.contractId });
    const second = await storeEvent({
      to: target.address,
      contractId: fake,
      routing: { kind: "u64", value: customer.routingId },
    });
    const third = await storeEvent({ to: target.address, contractId: fake });

    await drain();

    for (const event of [first, second, third]) {
      expect(await depositsOf(event.id)).toEqual([]);
      expect(await eventStatus(event.id)).toMatchObject({ status: "processed" });
    }
    expect(await balance(TENANT, vaultHoldings(target.id))).toBe(0n);
    expect(await exceptionsBy(TENANT, `unsupported_asset:${target.id}:${EURC.contractId}`)).toHaveLength(1);
    const fakeExceptions = await exceptionsBy(TENANT, `unsupported_asset:${target.id}:${fake}`);
    expect(fakeExceptions).toHaveLength(1);
    expect(fakeExceptions[0]).toMatchObject({
      type: "unsupported_asset",
      severity: "warning",
      subjectType: "chain_event",
    });
    // Repeats update the open exception with the latest event.
    expect(fakeExceptions[0]?.details).toMatchObject({ direction: "inbound", latestTransactionHash: third.txHash });
  });

  it("refuses deposits of a disabled asset but still records it leaving", async () => {
    const target = await vault();
    await admin.query("update destination_assets set enabled = false where destination_id = $1", [target.id]);
    const inbound = await storeEvent({ to: target.address });
    const outbound = await storeEvent({ from: target.address, to: fakeAddress("G") });

    await drain();

    expect(await depositsOf(inbound.id)).toEqual([]);
    expect(await exceptionsBy(TENANT, `unsupported_asset:${target.id}:${USDC.contractId}`)).toHaveLength(1);
    expect(await outflowsOf(outbound.id)).toHaveLength(1);
  });

  it("does not record an outflow of a token the destination never accepted", async () => {
    const target = await vault();
    const fake = fakeAddress("C");
    const event = await storeEvent({ from: target.address, to: fakeAddress("G"), contractId: fake });

    await drain();

    expect(await outflowsOf(event.id)).toEqual([]);
    const [exception] = await exceptionsBy(TENANT, `unsupported_asset:${target.id}:${fake}`);
    expect(exception?.details).toMatchObject({ direction: "outbound" });
  });
});

describe("outflows", () => {
  it("records an outflow: unclassified_outflow entry and outflow.detected", async () => {
    const target = await vault();
    const receiver = fakeAddress("G");
    const event = await storeEvent({ from: target.address, to: receiver, amount: 3_000_000n });

    expect(await processNextEvent(system, KEY, decoder)).toMatchObject({
      status: "processed",
      outflows: 1,
      deposits: 0,
    });

    const [outflow] = await outflowsOf(event.id);
    expect(outflow).toMatchObject({
      destinationId: target.id,
      fromAddress: target.address,
      toAddress: receiver,
      amount: 3_000_000n,
      classificationStatus: "unclassified",
      postingStatus: "posted",
    });
    const [entry] = await system.systemTx((tx) =>
      tx
        .select()
        .from(journalEntries)
        .where(eq(journalEntries.id, outflow?.journalEntryId as string)),
    );
    expect(entry).toMatchObject({ type: "outflow_detected", sourceType: "outflow", sourceId: outflow?.id });
    expect(await balance(TENANT, vaultHoldings(target.id))).toBe(-3_000_000n);
    expect(await balance(TENANT, unclassifiedOutflow(target.id))).toBe(3_000_000n);
    const [outbox] = await outboxFor(TENANT, `outflow.detected:${outflow?.id}`);
    expect(outbox?.payload).toMatchObject({
      object: { object: "outflow", kind: "transfer", internal_transfer_to: null, to: receiver, amount: "3000000" },
    });
  });

  it("records a burn as an outflow without a receiver", async () => {
    const target = await vault();
    const event = await storeEvent({ kind: "burn", from: target.address, to: null });

    await drain();

    expect((await outflowsOf(event.id))[0]).toMatchObject({ toAddress: null });
    expect(await exceptionsBy(TENANT, `clawback:${(await outflowsOf(event.id))[0]?.id}`)).toEqual([]);
  });

  it("records a clawback as an outflow and opens a critical exception", async () => {
    const target = await vault();
    const event = await storeEvent({ kind: "clawback", from: target.address, to: null });

    await drain();

    const [outflow] = await outflowsOf(event.id);
    const [exception] = await exceptionsBy(TENANT, `clawback:${outflow?.id}`);
    expect(exception).toMatchObject({
      type: "clawback",
      severity: "critical",
      subjectType: "outflow",
      subjectId: outflow?.id,
    });
    expect(await outboxFor(TENANT, `exception.opened:${exception?.id}`)).toHaveLength(1);
  });
});

describe("transfers between destinations", () => {
  it("records a transfer between two vaults of one tenant once, as an internal transfer", async () => {
    const from = await vault();
    const to = await vault();
    const customer = await customerOn(to);
    const event = await storeEvent({
      from: from.address,
      to: to.address,
      amount: 7_000_000n,
      routing: { kind: "u64", value: customer.routingId },
    });

    expect(await processNextEvent(system, KEY, decoder)).toMatchObject({
      status: "processed",
      outflows: 1,
      deposits: 0,
    });

    expect(await depositsOf(event.id)).toEqual([]);
    const [outflow] = await outflowsOf(event.id);
    const [entry] = await system.systemTx((tx) =>
      tx
        .select()
        .from(journalEntries)
        .where(eq(journalEntries.id, outflow?.journalEntryId as string)),
    );
    expect(entry).toMatchObject({ type: "internal_transfer", sourceType: "outflow", sourceId: outflow?.id });
    expect(await balance(TENANT, vaultHoldings(from.id))).toBe(-7_000_000n);
    expect(await balance(TENANT, vaultHoldings(to.id))).toBe(7_000_000n);
    expect(await balance(TENANT, unclassifiedOutflow(from.id))).toBe(0n);
    expect(await balance(TENANT, customerLiability(customer.customerId))).toBe(0n);
    const [outbox] = await outboxFor(TENANT, `outflow.detected:${outflow?.id}`);
    expect(outbox?.payload).toMatchObject({ object: { internal_transfer_to: toPublicId("dst", to.id) } });
  });

  it("records an outflow and a deposit when the vaults belong to different tenants", async () => {
    const from = await vault(TENANT);
    const to = await vault(OTHER);
    const customer = await customerOn(to);
    const event = await storeEvent({
      from: from.address,
      to: to.address,
      routing: { kind: "u64", value: customer.routingId },
    });

    expect(await processNextEvent(system, KEY, decoder)).toMatchObject({
      status: "processed",
      outflows: 1,
      deposits: 1,
    });

    expect((await outflowsOf(event.id))[0]).toMatchObject({ orgId: TENANT.orgId, destinationId: from.id });
    expect((await depositsOf(event.id))[0]).toMatchObject({
      orgId: OTHER.orgId,
      destinationId: to.id,
      customerId: customer.customerId,
    });
    expect(await balance(TENANT, unclassifiedOutflow(from.id))).toBe(10_000_000n);
    expect(await balance(OTHER, customerLiability(customer.customerId))).toBe(-10_000_000n);
  });

  it("falls back to an outflow when the receiving vault does not accept the asset", async () => {
    const from = await vault(TENANT, { assets: [USDC.id] });
    const to = await vault(TENANT, { assets: [EURC.id] });
    const event = await storeEvent({ from: from.address, to: to.address });

    await drain();

    const [outflow] = await outflowsOf(event.id);
    const [entry] = await system.systemTx((tx) =>
      tx
        .select()
        .from(journalEntries)
        .where(eq(journalEntries.id, outflow?.journalEntryId as string)),
    );
    expect(entry?.type).toBe("outflow_detected");
    expect(await exceptionsBy(TENANT, `unsupported_asset:${to.id}:${USDC.contractId}`)).toHaveLength(1);
  });

  it("ignores a transfer to oneself: nothing moved", async () => {
    const target = await vault();
    const event = await storeEvent({ from: target.address, to: target.address });

    expect(await processNextEvent(system, KEY, decoder)).toMatchObject({ status: "ignored", reason: "self_transfer" });

    expect(await outflowsOf(event.id)).toEqual([]);
    expect(await depositsOf(event.id)).toEqual([]);
  });
});

describe("event status", () => {
  it("ignores skipped events and events that involve no destination", async () => {
    const skipped = chainEventRow(streamId);
    await system.systemTx((tx) => tx.insert(chainEvents).values(skipped));
    const unrelated = await storeEvent({ from: fakeAddress("G"), to: fakeAddress("C") });

    expect(await processNextEvent(system, KEY, decoder)).toMatchObject({ status: "ignored", reason: "other_event" });
    expect(await processNextEvent(system, KEY, decoder)).toMatchObject({ status: "ignored", reason: "no_destination" });
    expect(await eventStatus(skipped.id)).toMatchObject({ status: "ignored", decoderVersion: 1 });
    expect(await eventStatus(unrelated.id)).toMatchObject({ status: "ignored" });
  });

  it("does not count payments from before a destination's first watched ledger", async () => {
    const event = chainEventRow(streamId, { contractId: USDC.contractId });
    const target = await vault(TENANT, { watchFromLedger: event.ledger + 1 });
    await system.systemTx((tx) => tx.insert(chainEvents).values(event));
    decodesTo(event, { to: target.address });

    expect(await processNextEvent(system, KEY, decoder)).toMatchObject({ status: "ignored", reason: "no_destination" });
  });

  it("ignores undecodable events of untrusted contracts without opening exceptions", async () => {
    const row = chainEventRow(streamId);
    await system.systemTx((tx) => tx.insert(chainEvents).values(row));
    outcomes.set(row.eventId, { status: "error", reason: "unexpected_data", detail: "value is not an i128" });

    expect(await processNextEvent(system, KEY, decoder)).toMatchObject({
      status: "ignored",
      reason: "untrusted_contract_unexpected_data",
    });
    expect(await eventStatus(row.id)).toMatchObject({
      status: "ignored",
      lastError: "unexpected_data: value is not an i128",
    });
    expect(
      await exceptionsBy({ orgId: PLATFORM_ORGANIZATION_ID, environment: "testnet" }, `decode_failed:${row.id}`),
    ).toEqual([]);
  });

  it("fails an undecodable event of a verified asset with a critical platform exception", async () => {
    const row = chainEventRow(streamId, { contractId: USDC.contractId });
    await system.systemTx((tx) => tx.insert(chainEvents).values(row));
    outcomes.set(row.eventId, { status: "error", reason: "unexpected_routing", detail: "to_muxed_id is a vec" });

    expect(await processNextEvent(system, KEY, decoder)).toMatchObject({
      status: "failed",
      reason: "unexpected_routing",
    });
    expect(await eventStatus(row.id)).toMatchObject({ status: "failed", decoderVersion: 1, processedAt: null });
    const [exception] = await exceptionsBy(
      { orgId: PLATFORM_ORGANIZATION_ID, environment: "testnet" },
      `decode_failed:${row.id}`,
    );
    expect(exception).toMatchObject({ type: "decode_failed", severity: "critical" });
    expect(exception?.details).toMatchObject({ eventId: row.eventId, reason: "unexpected_routing" });
  });

  it("retries a poison event, then sets it aside so later events still flow", async () => {
    const target = await vault();
    const poison = await storeEvent({ to: target.address });
    // The decoded identity does not match the stored row: an invariant violation (a bug).
    const outcome = outcomes.get(poison.eventId);
    if (outcome?.status !== "ok") throw new Error("setup");
    outcomes.set(poison.eventId, { status: "ok", event: { ...outcome.event, txHash: "f".repeat(64) } });
    const next = await storeEvent({ to: target.address });

    for (let attempt = 1; attempt <= 2; attempt++) {
      expect(await processNextEvent(system, KEY, decoder, { maxAttempts: 3 })).toMatchObject({
        status: "retry",
        eventId: poison.eventId,
        attempts: attempt,
      });
    }
    expect(await processNextEvent(system, KEY, decoder, { maxAttempts: 3 })).toMatchObject({
      status: "failed",
      reason: "processing_error",
    });
    expect(await eventStatus(poison.id)).toMatchObject({ status: "failed", attempts: 3 });
    expect((await eventStatus(poison.id))?.lastError).toMatch(/invariant_violation: decoded event does not match/);
    expect(await depositsOf(poison.id)).toEqual([]);
    const [exception] = await exceptionsBy(
      { orgId: PLATFORM_ORGANIZATION_ID, environment: "testnet" },
      `posting_failed:${poison.id}`,
    );
    expect(exception).toMatchObject({ type: "posting_failed", severity: "critical" });

    expect(await processNextEvent(system, KEY, decoder)).toMatchObject({ status: "processed", eventId: next.eventId });
  });

  it("stops a batch at an event to retry, so the caller can back off", async () => {
    const target = await vault();
    const poison = await storeEvent({ to: target.address });
    const outcome = outcomes.get(poison.eventId);
    if (outcome?.status !== "ok") throw new Error("setup");
    outcomes.set(poison.eventId, { status: "ok", event: { ...outcome.event, amount: 0n } });
    await storeEvent({ to: target.address });

    const batch = await processPendingEvents(system, KEY, decoder, { maxAttempts: 2 });
    expect(batch).toMatchObject({ processed: 0, idle: false, retry: { eventId: poison.eventId, attempts: 1 } });

    // The second attempt sets it aside and the rest of the queue is processed.
    expect(await processPendingEvents(system, KEY, decoder, { maxAttempts: 2 })).toMatchObject({
      processed: 1,
      failed: 1,
      idle: true,
    });
  });
});

describe("idempotency and order", () => {
  it("replays an event without posting anything twice", async () => {
    const target = await vault();
    const customer = await customerOn(target);
    const event = await storeEvent({ to: target.address, routing: { kind: "u64", value: customer.routingId } });
    const outbound = await storeEvent({ from: target.address, to: fakeAddress("G"), amount: 1_000_000n });
    await drain();

    // An audited replay (P4-T07) puts events back to pending; here the superuser does it.
    await admin.query("update chain_events set processing_status = 'pending' where id = any($1)", [
      [event.id, outbound.id],
    ]);
    expect(await processNextEvent(system, KEY, decoder)).toMatchObject({
      status: "processed",
      deposits: 0,
      duplicates: 1,
    });
    expect(await processNextEvent(system, KEY, decoder)).toMatchObject({
      status: "processed",
      outflows: 0,
      duplicates: 1,
    });

    expect(await depositsOf(event.id)).toHaveLength(1);
    expect(await outflowsOf(outbound.id)).toHaveLength(1);
    expect(await balance(TENANT, customerLiability(customer.customerId))).toBe(-10_000_000n);
    expect(await balance(TENANT, vaultHoldings(target.id))).toBe(9_000_000n);
  });

  it("processes in chain order (ledger, then event ID), whatever the insertion order", async () => {
    const target = await vault();
    const earlier = chainEventRow(streamId, { contractId: USDC.contractId });
    const later = chainEventRow(streamId, { contractId: USDC.contractId });
    const sameLedger = chainEventRow(streamId, {
      contractId: USDC.contractId,
      ledger: earlier.ledger,
      eventId: `${earlier.eventId.slice(0, 19)}-0000000001`,
    });
    // Stored newest first, so the table's physical order is the reverse of chain order.
    for (const row of [later, sameLedger, earlier]) {
      await system.systemTx((tx) => tx.insert(chainEvents).values(row));
      decodesTo(row, { to: target.address });
    }

    const order: string[] = [];
    for (let i = 0; i < 3; i++) {
      const result = await processNextEvent(system, KEY, decoder);
      if (result.status === "processed") order.push(result.eventId);
    }
    expect(order).toEqual([earlier.eventId, sameLedger.eventId, later.eventId]);
  });

  it("lets concurrent workers share the queue without double processing", async () => {
    const target = await vault();
    const customer = await customerOn(target);
    const events = [];
    for (let i = 0; i < 12; i++) {
      events.push(await storeEvent({ to: target.address, routing: { kind: "u64", value: customer.routingId } }));
    }

    const results = await Promise.all(
      Array.from({ length: 4 }, () => processPendingEvents(system, KEY, decoder, { maxEvents: 100 })),
    );

    expect(results.reduce((sum, r) => sum + r.processed, 0)).toBe(12);
    for (const event of events) expect(await depositsOf(event.id)).toHaveLength(1);
    expect(await balance(TENANT, customerLiability(customer.customerId))).toBe(-120_000_000n);
  });

  it("leaves nothing behind when the transaction fails part-way", async () => {
    const target = await vault();
    const event = await storeEvent({ to: target.address });
    // Make the outbox insert fail after the deposit and journal entry were written.
    await admin.query(
      `create function test_refuse_outbox() returns trigger language plpgsql as $$
       begin raise exception 'outbox refused for the test'; end $$`,
    );
    await admin.query(
      "create trigger test_refuse_outbox before insert on outbox_events for each row execute function test_refuse_outbox()",
    );
    try {
      expect(await processNextEvent(system, KEY, decoder)).toMatchObject({ status: "retry", attempts: 1 });
      expect(await depositsOf(event.id)).toEqual([]);
      expect(await balance(TENANT, vaultHoldings(target.id))).toBe(0n);
      expect((await eventStatus(event.id))?.lastError).toMatch(/outbox refused for the test/);
    } finally {
      await admin.query("drop trigger test_refuse_outbox on outbox_events");
      await admin.query("drop function test_refuse_outbox()");
    }
    await drain();
    expect(await depositsOf(event.id)).toHaveLength(1);
  });
});

describe("processor plumbing", () => {
  it("delivers chain_events notifications, and reports a dropped listener", async () => {
    const payloads: (string | undefined)[] = [];
    const closed: string[] = [];
    const listener = await NotificationListener.connect({
      url: database.urls.system,
      applicationName: "test-listener",
      channel: "chain_events",
      onNotify: (payload) => payloads.push(payload),
      onClosed: (reason) => closed.push(reason),
    });
    await system.systemTx((tx) => tx.execute(sql`select pg_notify('chain_events', 'stream-1')`));
    await system.systemTx((tx) => tx.execute(sql`select pg_notify('other_channel', 'ignored')`));
    await expect.poll(() => payloads).toEqual(["stream-1"]);

    // A notification inside a rolled-back transaction is never delivered.
    await system
      .systemTx(async (tx) => {
        await tx.execute(sql`select pg_notify('chain_events', 'rolled-back')`);
        throw new Error("roll back");
      })
      .catch(() => undefined);

    await admin.query(
      "select pg_terminate_backend(pid) from pg_stat_activity where application_name = 'test-listener'",
    );
    await expect.poll(() => closed.length).toBe(1);
    expect(listener.open).toBe(false);
    expect(payloads).toEqual(["stream-1"]);
    await listener.close();
  });

  it("lets only one instance hold a named processor lease", async () => {
    const key = advisoryLockKey("processor:stellar:testnet");
    const options = { url: database.urls.system, applicationName: "test-processor-lease" };
    const first = await StreamLease.tryAcquireKey("processor:stellar:testnet", key, options);
    expect(first?.held).toBe(true);
    expect(await StreamLease.tryAcquireKey("processor:stellar:testnet", key, options)).toBeNull();
    // Different from any stream's lock key.
    expect(key).not.toBe(advisoryLockKey(`indexer-stream:${streamId}`));
    await first?.release();
    const second = await StreamLease.tryAcquireKey("processor:stellar:testnet", key, options);
    expect(second?.held).toBe(true);
    await second?.release();
  });
});
