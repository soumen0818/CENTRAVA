// Stage 2 processor (P4-T05) against real PostgreSQL: every attribution outcome, unsupported assets,
// outflows, internal transfers, clawbacks, decode failures, poison events, replays and chain order.
// The decoder is a stand-in keyed by event ID (the real one lives in @centrava/stellar and has its
// own tests); everything after decoding is the production code path.
import { newUuid, toPublicId, type Uuid } from "@centrava/core";
import { customerLiability, suspense, unclassifiedOutflow, vaultHoldings } from "@centrava/ledger";
import { and, eq, sql } from "drizzle-orm";
import pg from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { MAX_SEPARATE_EXCEPTIONS } from "../../src/exceptions.js";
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
import { MAX_REPLAY_LEDGERS, requestReplay, runPendingReplays } from "../../src/processor/replay.js";
import * as schema from "../../src/schema/index.js";
import {
  type AppDatabase,
  createAppDatabase,
  createSystemDatabase,
  type SystemDatabase,
  type TenantPrincipal,
} from "../../src/tenant.js";
import { addressRow, chainEventRow, customerRow, destinationRow, fakeAddress } from "../factories.js";
import { expectPgError } from "../support/errors.js";
import { startTestDatabase, type TestDatabase } from "../support/postgres.js";
import { asOwner, insertOrganization } from "../support/tenants.js";

const {
  chainEvents,
  customers,
  depositAddresses,
  deposits,
  destinationAssets,
  destinations,
  exceptionDeposits,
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
  options: { assets?: Uuid[]; watchFromLedger?: number; address?: string } = {},
): Promise<Vault> {
  const row = destinationRow(tenant, {
    label: "Main vault",
    watchFromLedger: options.watchFromLedger ?? null,
    ...(options.address === undefined ? {} : { address: options.address }),
  });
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

describe("floods (threat model D3)", () => {
  const EXTRA = 5;
  const about = (tenant: TenantPrincipal, target: Vault) =>
    system.systemTx((tx) =>
      tx
        .select()
        .from(exceptions)
        .where(
          and(
            eq(exceptions.orgId, tenant.orgId),
            sql`${exceptions.details} ->> 'destination' = ${toPublicId("dst", target.id)}`,
          ),
        )
        .orderBy(exceptions.id),
    );
  const collectedBy = (exceptionId: string) =>
    system.systemTx((tx) => tx.select().from(exceptionDeposits).where(eq(exceptionDeposits.exceptionId, exceptionId)));
  const isCollective = (row: typeof exceptions.$inferSelect) => row.dedupeKey.includes("_flood:");
  const close = (ids: string[]) =>
    admin.query(
      "UPDATE exceptions SET status = 'dismissed', resolved_at = now(), resolution_note = 'dust' WHERE id = ANY($1)",
      [ids],
    );

  it("collects a dust flood in one exception, while every deposit is still booked and linked", async () => {
    const target = await vault();
    const calm = await vault();
    const events = [];
    for (let i = 0; i < MAX_SEPARATE_EXCEPTIONS + EXTRA; i++) {
      events.push(await storeEvent({ to: target.address, amount: 1n }));
    }
    await storeEvent({ to: calm.address, amount: 1n });
    await drain();

    const rows = await about(TENANT, target);
    expect(rows).toHaveLength(MAX_SEPARATE_EXCEPTIONS + 1);
    const [collective, ...others] = rows.filter(isCollective);
    if (collective === undefined) throw new Error("no collective exception");
    expect(others).toEqual([]);
    expect(collective).toMatchObject({
      type: "unmatched_deposit",
      severity: "warning",
      status: "open",
      subjectType: "destination",
      subjectId: target.id,
      details: { collective: true, count: EXTRA, latest: { transactionHash: events.at(-1)?.txHash } },
    });
    // Announced once, not once per deposit; the ledger and deposit.unmatched miss nothing.
    expect(await outboxFor(TENANT, `exception.opened:${collective.id}`)).toHaveLength(1);
    const total = BigInt(MAX_SEPARATE_EXCEPTIONS + EXTRA);
    expect(await balance(TENANT, vaultHoldings(target.id))).toBe(total);
    expect(await balance(TENANT, suspense(target.id))).toBe(-total);

    const expected = [];
    for (const event of events.slice(MAX_SEPARATE_EXCEPTIONS)) {
      const [deposit] = await depositsOf(event.id);
      expected.push(deposit?.id);
      expect(await outboxFor(TENANT, `deposit.unmatched:${deposit?.id}`)).toHaveLength(1);
    }
    expect((await collectedBy(collective.id)).map((link) => link.depositId).sort()).toEqual(expected.sort());
    // Another destination is not affected.
    expect((await about(TENANT, calm)).map(isCollective)).toEqual([false]);

    // The links are evidence: other tenants see none, the API cannot add any, nobody can change them.
    const links = (tenant: TenantPrincipal) => app.tenantTx(tenant, (tx) => tx.select().from(exceptionDeposits));
    expect((await links(TENANT)).filter((link) => link.exceptionId === collective.id)).toHaveLength(EXTRA);
    expect(await links(OTHER)).toEqual([]);
    const [separate] = await depositsOf(events[0]?.id ?? "");
    const link = { ...TENANT, depositId: separate?.id ?? "", exceptionId: collective.id };
    await expectPgError(
      app.tenantTx(TENANT, (tx) => tx.insert(exceptionDeposits).values(link)),
      "42501",
      /permission denied for table exception_deposits/,
    );
    await expectPgError(
      system.systemTx((tx) => tx.insert(exceptionDeposits).values({ ...link, ...OTHER })),
      "23503",
      /exception_deposits_(deposit|exception)_fk/,
    );
    await expect(
      admin.query("DELETE FROM exception_deposits WHERE exception_id = $1", [collective.id]),
    ).rejects.toThrow(/not allowed/);
  });

  it("keeps collecting until the collective exception is closed, then starts again", async () => {
    const target = await vault();
    const flood = async (n: number) => {
      for (let i = 0; i < n; i++) await storeEvent({ to: target.address, amount: 1n });
      await drain();
    };
    await flood(MAX_SEPARATE_EXCEPTIONS + 1);
    const first = await about(TENANT, target);
    const collective = first.find(isCollective);

    // Clearing the separate ones does not bring the flood back into the queue.
    await close(first.filter((row) => !isCollective(row)).map((row) => row.id));
    await flood(2);
    const second = await about(TENANT, target);
    expect(second).toHaveLength(first.length);
    expect(second.find(isCollective)?.details).toMatchObject({ count: 3 });

    // Closed: the next deposit gets its own exception, and the closed one keeps its evidence.
    await close([collective?.id ?? ""]);
    await flood(1);
    const third = await about(TENANT, target);
    expect(third).toHaveLength(first.length + 1);
    expect(third.at(-1)).toMatchObject({ status: "open", subjectType: "deposit" });
    expect(await collectedBy(collective?.id ?? "")).toHaveLength(3);
  });

  it("counts exactly when workers collect at the same time, and a replay collects nothing twice", async () => {
    const target = await vault();
    const events = [];
    for (let i = 0; i < MAX_SEPARATE_EXCEPTIONS + EXTRA; i++) {
      events.push(await storeEvent({ to: target.address, amount: 1n }));
    }
    await Promise.all([1, 2, 3, 4].map(() => processPendingEvents(system, KEY, decoder, { maxEvents: 1_000 })));
    await drain();
    const collective = (await about(TENANT, target)).find(isCollective);
    expect(await about(TENANT, target)).toHaveLength(MAX_SEPARATE_EXCEPTIONS + 1);
    expect(collective?.details).toMatchObject({ count: EXTRA });

    await admin.query("UPDATE chain_events SET processing_status = 'pending', processed_at = NULL WHERE id = ANY($1)", [
      events.map((event) => event.id),
    ]);
    expect(await drain()).toMatchObject({ processed: events.length, booked: { unmatchedDeposits: 0 } });
    const after = await about(TENANT, target);
    expect(after).toHaveLength(MAX_SEPARATE_EXCEPTIONS + 1);
    expect(after.find(isCollective)?.details).toMatchObject({ count: EXTRA });
  });

  it("collects fake tokens from many contracts too, but keeps updating a contract already reported", async () => {
    const target = await vault();
    const known = fakeAddress("C");
    await storeEvent({ to: target.address, contractId: known });
    for (let i = 0; i < MAX_SEPARATE_EXCEPTIONS + 1; i++) {
      await storeEvent({ to: target.address, contractId: fakeAddress("C") });
    }
    const repeat = await storeEvent({ to: target.address, contractId: known });
    await drain();

    const rows = await about(TENANT, target);
    expect(rows).toHaveLength(MAX_SEPARATE_EXCEPTIONS + 1);
    expect(rows.find(isCollective)).toMatchObject({ type: "unsupported_asset", details: { count: 2 } });
    const [own] = await exceptionsBy(TENANT, `unsupported_asset:${target.id}:${known}`);
    expect(own?.details).toMatchObject({ latestTransactionHash: repeat.txHash });
    expect(await balance(TENANT, vaultHoldings(target.id))).toBe(0n);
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

    // The organization whose payment is missing gets a notice of its own, without the internal error.
    const [notice, ...more] = await exceptionsBy(TENANT, `posting_failed:${poison.id}:${target.id}`);
    expect(more).toEqual([]);
    expect(notice).toMatchObject({ type: "posting_failed", severity: "critical", subjectType: "chain_event" });
    expect(notice?.details).toEqual({
      destination: toPublicId("dst", target.id),
      direction: "inbound",
      amount: "10000000",
      asset: USDC.contractId,
      network: NETWORK,
      transactionHash: poison.txHash,
      ledger: poison.ledger,
    });
    expect(await outboxFor(TENANT, `exception.opened:${notice?.id}`)).toHaveLength(1);
    expect(await exceptionsBy(OTHER, `posting_failed:${poison.id}:${target.id}`)).toEqual([]);

    expect(await processNextEvent(system, KEY, decoder)).toMatchObject({ status: "processed", eventId: next.eventId });
  });

  it("tells no organization about a failed event of a token it does not accept", async () => {
    const target = await vault();
    const poison = await storeEvent({ to: target.address, contractId: fakeAddress("C") });
    const outcome = outcomes.get(poison.eventId);
    if (outcome?.status !== "ok") throw new Error("setup");
    outcomes.set(poison.eventId, { status: "ok", event: { ...outcome.event, amount: 0n } });

    expect(await processNextEvent(system, KEY, decoder, { maxAttempts: 1 })).toMatchObject({ status: "failed" });
    expect(await exceptionsBy(TENANT, `posting_failed:${poison.id}:${target.id}`)).toEqual([]);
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

describe("replays", () => {
  const OPERATOR = newUuid() as Uuid;
  /** Stand-in for @centrava/stellar's addressTopic (db tests cannot import it). */
  const topicOf = (address: string) => `topic:${address}`;

  async function replay(from: number, to: number, destinationId?: string) {
    const id = await requestReplay(system, {
      ...KEY,
      ledgerFrom: from,
      ledgerTo: to,
      ...(destinationId === undefined ? {} : { destinationId }),
      requestedBy: OPERATOR,
      actorLabel: "ops@example.test",
      reason: "test replay",
    });
    const runs = await runPendingReplays(system, KEY, topicOf);
    return { id, runs };
  }

  it("replays a range twice without changing any balance, and audits the request", async () => {
    const target = await vault();
    const customer = await customerOn(target);
    const inbound = await storeEvent({ to: target.address, routing: { kind: "u64", value: customer.routingId } });
    const outbound = await storeEvent({ from: target.address, to: fakeAddress("G"), amount: 2_000_000n });
    await drain();
    const before = {
      holdings: await balance(TENANT, vaultHoldings(target.id)),
      liability: await balance(TENANT, customerLiability(customer.customerId)),
    };

    for (let round = 0; round < 2; round++) {
      const { id, runs } = await replay(inbound.ledger, outbound.ledger);
      expect(runs).toEqual([{ requestId: id, affected: 2 }]);
      expect(await eventStatus(inbound.id)).toMatchObject({ status: "pending", attempts: 0 });
      const result = await drain();
      expect(result.processed).toBe(2);
    }

    expect(await depositsOf(inbound.id)).toHaveLength(1);
    expect(await outflowsOf(outbound.id)).toHaveLength(1);
    expect(await balance(TENANT, vaultHoldings(target.id))).toBe(before.holdings);
    expect(await balance(TENANT, customerLiability(customer.customerId))).toBe(before.liability);

    const requests = await system.systemTx((tx) =>
      tx.select().from(schema.replayRequests).where(eq(schema.replayRequests.requestedBy, OPERATOR)),
    );
    expect(requests.length).toBeGreaterThanOrEqual(2);
    expect(requests[0]).toMatchObject({ status: "completed", affectedCount: 2, reason: "test replay" });
    // The indexer role may only add audit entries, never read them: check as the superuser.
    const { rows: audit } = await admin.query(
      "select org_id, actor_type, actor_id, actor_label, action, target_type from audit_logs where target_id = $1",
      [requests[0]?.id],
    );
    expect(audit).toEqual([
      {
        org_id: PLATFORM_ORGANIZATION_ID,
        actor_type: "user",
        actor_id: OPERATOR,
        actor_label: "ops@example.test",
        action: "indexer.replay_requested",
        target_type: "replay_request",
      },
    ]);
  });

  it("flags a deposit that today's decoding contradicts, and changes nothing", async () => {
    const target = await vault();
    const customer = await customerOn(target);
    const event = await storeEvent({
      to: target.address,
      amount: 10_000_000n,
      routing: { kind: "u64", value: customer.routingId },
    });
    await drain();
    const [deposit] = await depositsOf(event.id);

    // "A decoder fix" now reads a different amount and routing ID.
    decodesTo(event, {
      decoderVersion: 2,
      from: deposit?.fromAddress ?? null,
      to: target.address,
      amount: 9_000_000n,
      routing: { kind: "u64", value: 7n },
    });
    await replay(event.ledger, event.ledger);
    const result = await processNextEvent(system, KEY, decoder);

    expect(result).toMatchObject({ status: "processed", divergences: 1, deposits: 0 });
    const [exception] = await exceptionsBy(TENANT, `replay_divergence:${deposit?.id}`);
    expect(exception).toMatchObject({
      type: "replay_divergence",
      severity: "critical",
      subjectType: "deposit",
      subjectId: deposit?.id,
    });
    expect(exception?.details).toMatchObject({
      fields: ["amount", "routing"],
      recorded: { amount: "10000000", decoderVersion: 1 },
      decoded: { amount: "9000000", routingValue: "7", decoderVersion: 2 },
    });
    expect(await outboxFor(TENANT, `exception.opened:${exception?.id}`)).toHaveLength(1);
    expect(await depositsOf(event.id)).toEqual([deposit]);
    expect(await balance(TENANT, customerLiability(customer.customerId))).toBe(-10_000_000n);
    expect(await eventStatus(event.id)).toMatchObject({ status: "processed", decoderVersion: 2 });
  });

  it("posts nothing new when a replay diverges, even for another destination", async () => {
    const first = await vault();
    const second = await vault();
    const event = await storeEvent({ to: first.address });
    await drain();
    const [deposit] = await depositsOf(event.id);

    decodesTo(event, { from: deposit?.fromAddress ?? null, to: second.address });
    await replay(event.ledger, event.ledger);

    expect(await processNextEvent(system, KEY, decoder)).toMatchObject({
      status: "processed",
      divergences: 1,
      deposits: 0,
    });
    expect(await depositsOf(event.id)).toEqual([deposit]);
    expect(await balance(TENANT, vaultHoldings(second.id))).toBe(0n);
  });

  it("flags recorded movements when the event no longer decodes to a movement", async () => {
    const target = await vault();
    const event = await storeEvent({ from: target.address, to: fakeAddress("G") });
    await drain();
    const [outflow] = await outflowsOf(event.id);

    outcomes.set(event.eventId, { status: "skip", reason: "other_event" });
    await replay(event.ledger, event.ledger);

    expect(await processNextEvent(system, KEY, decoder)).toMatchObject({ status: "processed", divergences: 1 });
    const [exception] = await exceptionsBy(TENANT, `replay_divergence:${outflow?.id}`);
    expect(exception?.details).toMatchObject({
      fields: ["decoding"],
      decoded: { status: "skip", reason: "other_event" },
    });
    expect(await eventStatus(event.id)).toMatchObject({ status: "processed" });
  });

  it("does not flag a new decoder version that reads the same facts", async () => {
    const target = await vault();
    const event = await storeEvent({ to: target.address });
    await drain();
    const outcome = outcomes.get(event.eventId);
    if (outcome?.status !== "ok") throw new Error("setup");
    outcomes.set(event.eventId, { status: "ok", event: { ...outcome.event, decoderVersion: 2 } });

    await replay(event.ledger, event.ledger);
    expect(await processNextEvent(system, KEY, decoder)).toMatchObject({
      status: "processed",
      divergences: 0,
      duplicates: 1,
    });
  });

  it("records the side of a transfer whose destination was registered later (another tenant)", async () => {
    const from = await vault(TENANT);
    const laterAddress = fakeAddress("C");
    const event = await storeEvent({ from: from.address, to: laterAddress });
    await drain();
    expect(await depositsOf(event.id)).toEqual([]);

    const later = await vault(OTHER, { address: laterAddress });
    await replay(event.ledger, event.ledger);
    expect(await processNextEvent(system, KEY, decoder)).toMatchObject({
      status: "processed",
      deposits: 1,
      duplicates: 1,
    });

    expect((await depositsOf(event.id))[0]).toMatchObject({ orgId: OTHER.orgId, destinationId: later.id });
    expect(await outflowsOf(event.id)).toHaveLength(1);
    expect(await balance(OTHER, vaultHoldings(later.id))).toBe(10_000_000n);
    expect(await balance(TENANT, unclassifiedOutflow(from.id))).toBe(10_000_000n);
  });

  it("books a later-registered vault of the same tenant as a deposit, never twice", async () => {
    const from = await vault(TENANT);
    const laterAddress = fakeAddress("C");
    const event = await storeEvent({ from: from.address, to: laterAddress });
    await drain();
    const later = await vault(TENANT, { address: laterAddress });

    for (let round = 0; round < 2; round++) {
      await replay(event.ledger, event.ledger);
      await drain();
    }

    // The outflow keeps its outflow_detected entry; the new vault's side is a deposit (to suspense).
    const [outflow] = await outflowsOf(event.id);
    const [entry] = await system.systemTx((tx) =>
      tx
        .select()
        .from(journalEntries)
        .where(eq(journalEntries.id, outflow?.journalEntryId as string)),
    );
    expect(entry?.type).toBe("outflow_detected");
    expect(await depositsOf(event.id)).toHaveLength(1);
    expect(await balance(TENANT, vaultHoldings(later.id))).toBe(10_000_000n);
    expect(await balance(TENANT, vaultHoldings(from.id))).toBe(-10_000_000n);
  });

  it("keeps an internal transfer internal on replay (the receiver is not posted again)", async () => {
    const from = await vault();
    const to = await vault();
    const event = await storeEvent({ from: from.address, to: to.address });
    await drain();
    await replay(event.ledger, event.ledger);
    await drain();
    expect(await depositsOf(event.id)).toEqual([]);
    expect(await balance(TENANT, vaultHoldings(to.id))).toBe(10_000_000n);
  });

  it("does not turn a recorded deposit into an internal transfer when the sender registers later", async () => {
    const laterAddress = fakeAddress("C");
    const to = await vault();
    const event = await storeEvent({ from: laterAddress, to: to.address });
    await drain();
    const later = await vault(TENANT, { address: laterAddress });

    await replay(event.ledger, event.ledger);
    await drain();

    const [outflow] = await outflowsOf(event.id);
    const [entry] = await system.systemTx((tx) =>
      tx
        .select()
        .from(journalEntries)
        .where(eq(journalEntries.id, outflow?.journalEntryId as string)),
    );
    expect(entry?.type).toBe("outflow_detected");
    expect(outflow?.destinationId).toBe(later.id);
    expect(await balance(TENANT, vaultHoldings(to.id))).toBe(10_000_000n);
  });

  it("limits a destination replay to the events that name the destination", async () => {
    const mine = await vault();
    const other = await vault();
    const row = chainEventRow(streamId, { contractId: USDC.contractId, topicsXdr: ["t", topicOf(mine.address)] });
    const unrelated = chainEventRow(streamId, {
      contractId: USDC.contractId,
      topicsXdr: ["t", topicOf(other.address)],
    });
    await system.systemTx((tx) => tx.insert(chainEvents).values([row, unrelated]));
    decodesTo(row, { to: mine.address });
    decodesTo(unrelated, { to: other.address });
    await drain();

    const { runs } = await replay(row.ledger, unrelated.ledger, mine.id);
    expect(runs[0]?.affected).toBe(1);
    expect(await eventStatus(row.id)).toMatchObject({ status: "pending" });
    expect(await eventStatus(unrelated.id)).toMatchObject({ status: "processed" });
    await drain();
  });

  it("gives a failed event a fresh start after the fix", async () => {
    const target = await vault();
    const event = await storeEvent({ to: target.address });
    const good = outcomes.get(event.eventId);
    if (good?.status !== "ok") throw new Error("setup");
    outcomes.set(event.eventId, { status: "ok", event: { ...good.event, txHash: "e".repeat(64) } });
    for (let i = 0; i < 2; i++) await processNextEvent(system, KEY, decoder, { maxAttempts: 2 });
    expect(await eventStatus(event.id)).toMatchObject({ status: "failed", attempts: 2 });

    outcomes.set(event.eventId, good); // the bug is fixed
    await replay(event.ledger, event.ledger);
    expect(await eventStatus(event.id)).toMatchObject({ status: "pending", attempts: 0, lastError: null });
    await drain();
    expect(await depositsOf(event.id)).toHaveLength(1);
  });

  it.each([
    ["a reversed range", { ledgerFrom: 10, ledgerTo: 9 }, /must not be after/],
    ["a range that is too large", { ledgerFrom: 1, ledgerTo: MAX_REPLAY_LEDGERS + 1 }, /at most/],
    ["a blank reason", { reason: "  " }, /needs a reason/],
    ["a blank actor", { actorLabel: " " }, /actorLabel/],
  ])("refuses %s", async (_name, override, message) => {
    await expect(
      requestReplay(system, {
        ...KEY,
        ledgerFrom: 1,
        ledgerTo: 2,
        requestedBy: OPERATOR,
        actorLabel: "ops@example.test",
        reason: "test",
        ...override,
      }),
    ).rejects.toThrow(message);
  });
});
