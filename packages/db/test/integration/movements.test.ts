// Read side of deposits, outflows, journal entries and balances (P5-T10) against a real PostgreSQL:
// the rows are made by the production processor (stand-in decoder), read back as centrava_app
// under row-level security. Also: keyset pages stay stable while new rows arrive, evidence only
// reaches the tenant that owns the movement, and migration 0020 classifies existing outflows.
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { newUuid, type Uuid } from "@centrava/core";
import { drizzle } from "drizzle-orm/node-postgres";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ensureLiveStream } from "../../src/indexer/streams.js";
import {
  customerBalances,
  destinationBalances,
  findJournalEntry,
  listJournalEntries,
  loadJournalEntries,
} from "../../src/ledger-reads.js";
import { MIGRATIONS_FOLDER, runMigrations } from "../../src/migrate.js";
import {
  depositStatus,
  findDeposit,
  findOutflow,
  listDeposits,
  listOutflows,
  loadMovementEvidence,
} from "../../src/movements.js";
import {
  type DecodeOutcome,
  type EventDecoder,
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
  type Tx,
} from "../../src/tenant.js";
import { addressRow, chainEventRow, customerRow, destinationRow, fakeAddress } from "../factories.js";
import { startTestDatabase, type TestDatabase } from "../support/postgres.js";
import { asOwner, insertOrganization } from "../support/tenants.js";

const { chainEvents, customers, depositAddresses, destinationAssets, destinations } = schema;

const NETWORK = "stellar:testnet" as const;
const KEY = { network: NETWORK, networkEpoch: 1 };
const TENANT: TenantPrincipal = { orgId: newUuid(), environment: "testnet" };
const OTHER: TenantPrincipal = { orgId: newUuid(), environment: "testnet" };
const USDC = { id: newUuid() as Uuid, contractId: fakeAddress("C") };
const EURC = { id: newUuid() as Uuid, contractId: fakeAddress("C") };

let database: TestDatabase;
let system: SystemDatabase;
let app: AppDatabase;
let streamId: string;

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

async function vault(tenant: TenantPrincipal = TENANT): Promise<Vault> {
  const row = destinationRow(tenant, { label: "Vault" });
  await app.tenantTx(tenant, async (tx) => {
    await tx.insert(destinations).values(row);
    for (const assetId of [USDC.id, EURC.id]) {
      await tx.insert(destinationAssets).values({ ...tenant, destinationId: row.id, assetId, network: NETWORK });
    }
  });
  return { id: row.id as Uuid, address: row.address, tenant };
}

async function customerOn(target: Vault) {
  const customer = customerRow(target.tenant);
  const address = addressRow(target.tenant, customer.id, target.id);
  await app.tenantTx(target.tenant, async (tx) => {
    await tx.insert(customers).values(customer);
    await tx.insert(depositAddresses).values(address);
  });
  return { customerId: customer.id as Uuid, addressId: address.id as Uuid, routingId: address.routingId };
}

/** Stores an event that decodes to `movement` (not processed yet). */
async function storeEvent(movement: Partial<TokenMovement>, contractId: string = USDC.contractId) {
  const row = chainEventRow(streamId, { contractId });
  await system.systemTx((tx) => tx.insert(chainEvents).values(row));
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
  return row;
}

const drain = () => processPendingEvents(system, KEY, decoder, { maxEvents: 1_000 });

const read = <T>(tenant: TenantPrincipal, fn: (tx: Tx) => Promise<T>) => app.tenantTx(tenant, fn);

beforeAll(async () => {
  database = await startTestDatabase();
  await runMigrations(database.urls.owner);
  system = createSystemDatabase({ url: database.urls.system, applicationName: "test-processor", max: 4 });
  app = createAppDatabase({ url: database.urls.app, applicationName: "test-api", max: 4 });
  await insertOrganization(database, TENANT.orgId, "org-movements");
  await insertOrganization(database, OTHER.orgId, "org-movements-other");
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
  await app?.close();
  await system?.close();
  await database?.stop();
});

describe("deposits", () => {
  it("lists newest first with every filter, and finds one", async () => {
    const target = await vault();
    const alice = await customerOn(target);
    const credited = await storeEvent({
      to: target.address,
      amount: 1_250_000_000n,
      routing: { kind: "u64", value: alice.routingId },
    });
    const unmatched = await storeEvent({ to: target.address, amount: 5_000_000n, routing: { kind: "u64", value: 1n } });
    const euro = await storeEvent(
      { to: target.address, amount: 7n, routing: { kind: "u64", value: alice.routingId } },
      EURC.contractId,
    );
    await drain();

    const all = await read(TENANT, (tx) => listDeposits(tx, { limit: 10, destinationId: target.id }));
    expect(all.hasMore).toBe(false);
    expect(all.deposits.map((d) => d.ledgerSeq)).toEqual([euro.ledger, unmatched.ledger, credited.ledger]);
    const [newest] = all.deposits;
    expect(newest).toMatchObject({
      environment: "testnet",
      network: NETWORK,
      asset: { id: EURC.id, displaySymbol: "EURC", contractId: EURC.contractId, decimals: 7 },
      amount: 7n,
      customerId: alice.customerId,
      depositAddressId: alice.addressId,
      routingKind: "u64",
      routingValue: alice.routingId.toString(),
      txHash: euro.txHash,
      chainEventId: euro.id,
    });
    expect(newest?.journalEntryId).toEqual(expect.any(String));

    const ids = async (filters: Omit<Parameters<typeof listDeposits>[1], "limit">) =>
      (await read(TENANT, (tx) => listDeposits(tx, { limit: 10, destinationId: target.id, ...filters }))).deposits.map(
        (d) => d.ledgerSeq,
      );
    expect(await ids({ status: "unmatched" })).toEqual([unmatched.ledger]);
    expect(await ids({ status: "credited" })).toEqual([euro.ledger, credited.ledger]);
    expect(await ids({ status: "failed" })).toEqual([]);
    expect(await ids({ customerId: alice.customerId })).toEqual([euro.ledger, credited.ledger]);
    expect(await ids({ depositAddressId: alice.addressId })).toEqual([euro.ledger, credited.ledger]);
    expect(await ids({ assetId: USDC.id })).toEqual([unmatched.ledger, credited.ledger]);
    expect(await ids({ txHash: unmatched.txHash })).toEqual([unmatched.ledger]);
    expect(await ids({ ledgerGte: unmatched.ledger, ledgerLt: euro.ledger })).toEqual([unmatched.ledger]);
    expect(await ids({ createdGte: new Date(Date.now() + 60_000) })).toEqual([]);
    expect(await ids({ createdLt: new Date(Date.now() + 60_000) })).toHaveLength(3);

    const page = await read(TENANT, (tx) => listDeposits(tx, { limit: 2, destinationId: target.id }));
    expect(page.hasMore).toBe(true);
    const rest = await read(TENANT, (tx) =>
      listDeposits(tx, { limit: 2, destinationId: target.id, startingAfter: page.deposits[1]?.id }),
    );
    expect(rest).toMatchObject({ hasMore: false, deposits: [{ ledgerSeq: credited.ledger }] });

    const found = await read(TENANT, (tx) => findDeposit(tx, newest?.id as string));
    expect(found).toEqual(newest);
    expect(depositStatus(found as NonNullable<typeof found>)).toBe("credited");
    expect(depositStatus({ postingStatus: "posted", attributionStatus: "unmatched" })).toBe("unmatched");
    expect(depositStatus({ postingStatus: "failed", attributionStatus: "attributed" })).toBe("failed");
    expect(depositStatus({ postingStatus: "posted", attributionStatus: "manually_attributed" })).toBe("credited");
  });

  it("hides other tenants' deposits, and their evidence", async () => {
    const theirs = await vault(OTHER);
    const event = await storeEvent({ to: theirs.address, routing: { kind: "none" } });
    await drain();
    const [deposit] = (await read(OTHER, (tx) => listDeposits(tx, { limit: 5, destinationId: theirs.id }))).deposits;
    expect(deposit).toBeDefined();

    expect(await read(TENANT, (tx) => findDeposit(tx, deposit?.id as string))).toBeUndefined();
    expect(await read(TENANT, (tx) => listDeposits(tx, { limit: 5, destinationId: theirs.id }))).toEqual({
      deposits: [],
      hasMore: false,
    });
    expect((await read(TENANT, (tx) => loadMovementEvidence(tx, [event.id]))).size).toBe(0);
    expect(await read(TENANT, (tx) => findJournalEntry(tx, deposit?.journalEntryId as string))).toBeUndefined();

    const evidence = await read(OTHER, (tx) => loadMovementEvidence(tx, [event.id, event.id, newUuid()]));
    expect([...evidence.values()]).toEqual([
      {
        chainEventId: event.id,
        eventId: event.eventId,
        contractId: event.contractId,
        eventType: "contract",
        topicsXdr: event.topicsXdr,
        valueXdr: event.valueXdr,
      },
    ]);
  });

  it("gives evidence only for events that one of the tenant's movements points to", async () => {
    const stray = chainEventRow(streamId, { contractId: fakeAddress("C") });
    await system.systemTx((tx) => tx.insert(chainEvents).values(stray));
    await drain(); // the stand-in decoder skips it
    expect((await read(TENANT, (tx) => loadMovementEvidence(tx, [stray.id]))).size).toBe(0);
    expect((await read(TENANT, (tx) => loadMovementEvidence(tx, []))).size).toBe(0);
  });
});

describe("outflows", () => {
  it("stores and filters the kind, and names the receiver of an internal transfer", async () => {
    const from = await vault();
    const to = await vault();
    const receiver = fakeAddress("G");
    const sent = await storeEvent({ from: from.address, to: receiver, amount: 3_000_000n });
    const burned = await storeEvent({ kind: "burn", from: from.address, to: null, amount: 2n });
    const clawed = await storeEvent({ kind: "clawback", from: from.address, to: null, amount: 1n });
    const internal = await storeEvent({ from: from.address, to: to.address, amount: 4n });
    await drain();

    const page = await read(TENANT, (tx) => listOutflows(tx, { limit: 10, destinationId: from.id }));
    expect(page.outflows.map((o) => [o.kind, o.toAddress, o.internalTransferTo])).toEqual([
      ["transfer", to.address, to.id],
      ["clawback", null, null],
      ["burn", null, null],
      ["transfer", receiver, null],
    ]);
    expect(page.outflows[3]).toMatchObject({
      fromAddress: from.address,
      classificationStatus: "unclassified",
      amount: 3_000_000n,
      ledgerSeq: sent.ledger,
      asset: { id: USDC.id },
    });

    const kinds = async (filters: Omit<Parameters<typeof listOutflows>[1], "limit">) =>
      (await read(TENANT, (tx) => listOutflows(tx, { limit: 10, destinationId: from.id, ...filters }))).outflows.map(
        (o) => o.ledgerSeq,
      );
    expect(await kinds({ kind: "burn" })).toEqual([burned.ledger]);
    expect(await kinds({ kind: "clawback" })).toEqual([clawed.ledger]);
    expect(await kinds({ classificationStatus: "unclassified" })).toHaveLength(4);
    expect(await kinds({ classificationStatus: "treasury" })).toEqual([]);
    expect(await kinds({ txHash: internal.txHash })).toEqual([internal.ledger]);

    const found = await read(TENANT, (tx) => findOutflow(tx, page.outflows[0]?.id as string));
    expect(found).toEqual(page.outflows[0]);
    expect(await read(OTHER, (tx) => findOutflow(tx, page.outflows[0]?.id as string))).toBeUndefined();
    const evidence = await read(TENANT, (tx) => loadMovementEvidence(tx, [clawed.id]));
    expect(evidence.get(clawed.id)?.eventId).toBe(clawed.eventId);
  });
});

describe("journal entries and balances", () => {
  it("lists entries with balanced postings, filters them, and sums balances from postings", async () => {
    const target = await vault();
    const bob = await customerOn(target);
    const first = await storeEvent({
      to: target.address,
      amount: 100n,
      routing: { kind: "u64", value: bob.routingId },
    });
    const second = await storeEvent({ to: target.address, amount: 50n, routing: { kind: "none" } });
    const out = await storeEvent({ from: target.address, to: fakeAddress("G"), amount: 30n });
    await drain();

    const [deposit] = (
      await read(TENANT, (tx) => listDeposits(tx, { limit: 1, destinationId: target.id, ledgerLt: second.ledger }))
    ).deposits;
    const byDeposit = await read(TENANT, (tx) => listJournalEntries(tx, { limit: 5, sourceId: deposit?.id }));
    expect(byDeposit.entries).toHaveLength(1);
    const entry = byDeposit.entries[0];
    expect(entry).toMatchObject({
      id: deposit?.journalEntryId,
      environment: "testnet",
      type: "deposit_credit",
      sourceType: "deposit",
      sourceId: deposit?.id,
      ledgerSeq: first.ledger,
      actorType: "system",
      actorId: null,
      reason: null,
      reversesEntryId: null,
    });
    expect(entry?.postings.map((p) => [p.accountType, p.amount, p.destinationId, p.customerId])).toEqual([
      ["vault_holdings", 100n, target.id, null],
      ["customer_liability", -100n, null, bob.customerId],
    ]);

    const ranged = await read(TENANT, (tx) =>
      listJournalEntries(tx, { limit: 10, ledgerGte: first.ledger, ledgerLt: out.ledger + 1 }),
    );
    expect(ranged.entries.map((e) => e.type)).toEqual(["outflow_detected", "deposit_suspense", "deposit_credit"]);
    for (const e of ranged.entries) expect(e.postings.reduce((sum, p) => sum + p.amount, 0n)).toBe(0n);
    const suspenseOnly = await read(TENANT, (tx) =>
      listJournalEntries(tx, { limit: 10, type: "deposit_suspense", ledgerGte: first.ledger }),
    );
    expect(suspenseOnly.entries.map((e) => e.ledgerSeq)).toEqual([second.ledger]);
    const loaded = await read(TENANT, (tx) => loadJournalEntries(tx, [entry?.id as string, newUuid()]));
    expect([...loaded.keys()]).toEqual([entry?.id]);

    expect(await read(TENANT, (tx) => customerBalances(tx, bob.customerId))).toEqual([
      { asset: { id: USDC.id, displaySymbol: "USDC", contractId: USDC.contractId, decimals: 7 }, sum: -100n },
    ]);
    expect(await read(TENANT, (tx) => customerBalances(tx, bob.customerId, first.ledger - 1))).toEqual([
      expect.objectContaining({ sum: 0n }),
    ]);
    expect(await read(OTHER, (tx) => customerBalances(tx, bob.customerId))).toEqual([]);

    const balances = await read(TENANT, (tx) => destinationBalances(tx, { destinationId: target.id }));
    expect(balances).toEqual([
      {
        destinationId: target.id,
        asset: expect.objectContaining({ id: USDC.id }),
        vaultHoldings: 120n,
        suspense: -50n,
        unclassifiedOutflow: 30n,
      },
    ]);
    const before = await read(TENANT, (tx) =>
      destinationBalances(tx, { destinationId: target.id, assetId: USDC.id, asOfLedger: second.ledger }),
    );
    expect(before).toMatchObject([{ vaultHoldings: 150n, suspense: -50n, unclassifiedOutflow: 0n }]);
    expect(await read(TENANT, (tx) => destinationBalances(tx, { destinationId: target.id, assetId: EURC.id }))).toEqual(
      [],
    );
    expect(await read(OTHER, (tx) => destinationBalances(tx, { destinationId: target.id }))).toEqual([]);
  });
});

describe("keyset pages", () => {
  it("never repeat or skip a row while new deposits arrive between and during page reads", async () => {
    const target = await vault();
    for (let i = 0; i < 25; i++) await storeEvent({ to: target.address, amount: BigInt(i + 1) });
    await drain();
    const existing = (
      await read(TENANT, (tx) => listDeposits(tx, { limit: 100, destinationId: target.id }))
    ).deposits.map((d) => d.id);
    expect(existing).toHaveLength(25);

    // A writer keeps adding deposits while the reader pages through, 4 at a time.
    let writing = true;
    const writer = (async () => {
      while (writing) {
        await storeEvent({ to: target.address, amount: 1n });
        await drain();
      }
    })();
    const seen: string[] = [];
    let cursor: string | undefined;
    try {
      for (;;) {
        const page = await read(TENANT, (tx) =>
          listDeposits(tx, { limit: 4, destinationId: target.id, startingAfter: cursor }),
        );
        seen.push(...page.deposits.map((d) => d.id));
        await storeEvent({ to: target.address, amount: 2n }); // and one more between pages
        if (!page.hasMore) break;
        cursor = page.deposits.at(-1)?.id;
      }
    } finally {
      writing = false;
      await writer;
      await drain();
    }

    expect(new Set(seen).size).toBe(seen.length);
    expect([...seen].sort().reverse()).toEqual(seen);
    expect(seen.filter((id) => existing.includes(id))).toEqual(existing);
  });
});

describe("migration 0020", () => {
  it("classifies existing outflows from their stored events", async () => {
    const fresh = await startTestDatabase();
    const folder = mkdtempSync(join(tmpdir(), "centrava-migrations-"));
    try {
      cpSync(MIGRATIONS_FOLDER, folder, { recursive: true });
      const journalPath = join(folder, "meta", "_journal.json");
      const journal = JSON.parse(readFileSync(journalPath, "utf8")) as { entries: { tag: string }[] };
      const index = journal.entries.findIndex((entry) => entry.tag === "0020_outflow-kind");
      expect(index).toBeGreaterThan(0);
      writeFileSync(journalPath, JSON.stringify({ ...journal, entries: journal.entries.slice(0, index) }));
      await runMigrations(fresh.urls.owner, folder);

      const pool = new pg.Pool({ connectionString: fresh.urls.superuser, max: 1 });
      const db = drizzle(pool, { schema });
      const tenant: TenantPrincipal = { orgId: newUuid(), environment: "testnet" };
      const asset = newUuid();
      await pool.query("insert into organizations (id, name, slug) values ($1, 'o', 'o')", [tenant.orgId]);
      await pool.query(
        `insert into assets (id, network, contract_id, kind, code, issuer, decimals, display_symbol, display_name, verified)
         values ($1, $2, $3, 'sac_classic', 'USDC', $4, 7, 'USDC', 'USDC', true)`,
        [asset, NETWORK, fakeAddress("C"), fakeAddress("G")],
      );
      const destination = destinationRow(tenant);
      await db.insert(destinations).values(destination);
      await db
        .insert(destinationAssets)
        .values({ ...tenant, destinationId: destination.id, assetId: asset, network: NETWORK });
      const stream = await db.transaction((tx) => ensureLiveStream(tx, { ...KEY, destinationGroup: 0 }));
      // The topics as @stellar/stellar-sdk 17.5.0 encodes them: xdr.ScVal.scvSymbol(name).toXDR("base64").
      const topics = {
        transfer: "AAAADwAAAAh0cmFuc2Zlcg==",
        burn: "AAAADwAAAARidXJu",
        clawback: "AAAADwAAAAhjbGF3YmFjaw==",
      };
      const cases = [
        ["transfer", fakeAddress("G")],
        ["burn", null],
        ["clawback", null],
      ] as const;
      const ids: Record<string, string> = {};
      for (const [kind, to] of cases) {
        const event = chainEventRow(stream.id, { topicsXdr: [topics[kind]] });
        await db.insert(chainEvents).values(event);
        const id = newUuid();
        ids[kind] = id;
        await pool.query(
          `insert into outflows (id, org_id, environment, network, destination_id, chain_event_id, tx_hash,
             operation_index, event_index, ledger_seq, ledger_closed_at, asset_id, amount, chain_status,
             posting_status, decoder_version, from_address, to_address)
           values ($1, $2, 'testnet', $3, $4, $5, $6, 0, 0, $7, now(), $8, 5, 'confirmed', 'failed', 1, $9, $10)`,
          [
            id,
            tenant.orgId,
            NETWORK,
            destination.id,
            event.id,
            event.txHash,
            event.ledger,
            asset,
            destination.address,
            to,
          ],
        );
      }
      await pool.end();

      await runMigrations(fresh.urls.owner);
      const check = new pg.Client({ connectionString: fresh.urls.superuser });
      await check.connect();
      try {
        const rows = await check.query<{ id: string; kind: string }>("select id, kind from outflows");
        expect(Object.fromEntries(rows.rows.map((row) => [row.id, row.kind]))).toEqual({
          [ids["transfer"] as string]: "transfer",
          [ids["burn"] as string]: "burn",
          [ids["clawback"] as string]: "clawback",
        });
        const forced = await check.query<{ relforcerowsecurity: boolean }>(
          "select relforcerowsecurity from pg_class where relname = 'outflows'",
        );
        expect(forced.rows[0]?.relforcerowsecurity).toBe(true);
      } finally {
        await check.end();
      }
    } finally {
      rmSync(folder, { recursive: true, force: true });
      await fresh.stop();
    }
  });
});
