// Platform tables (P2-T06): exceptions, reconciliation, API keys, webhooks, outbox, idempotency, audit.
import { randomBytes } from "node:crypto";
import { newUuid, rawAmount } from "@centrava/core";
import { eq, sql } from "drizzle-orm";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { runMigrations } from "../../src/migrate.js";
import * as schema from "../../src/schema/index.js";
import {
  type AppDatabase,
  createAppDatabase,
  createSystemDatabase,
  type SystemDatabase,
  type TenantPrincipal,
} from "../../src/tenant.js";
import { CHECK, DENIED, expectPgError, FOREIGN_KEY, UNIQUE } from "../support/errors.js";
import { startTestDatabase, type TestDatabase } from "../support/postgres.js";
import { createTenantData, insertAsset, insertOrganization, type TenantData } from "../support/tenants.js";

const {
  apiKeys,
  auditLogs,
  exceptionEvents,
  exceptions,
  idempotencyKeys,
  outboxEvents,
  reconciliationAssetChecks,
  reconciliationItems,
  reconciliationRuns,
  webhookAttempts,
  webhookDeliveries,
  webhookEndpoints,
} = schema;

type Insert<T extends { $inferInsert: unknown }> = Partial<T["$inferInsert"]>;

const A: TenantPrincipal = { orgId: newUuid(), environment: "testnet" };
const A_MAINNET: TenantPrincipal = { orgId: A.orgId, environment: "mainnet" };
const B: TenantPrincipal = { orgId: newUuid(), environment: "testnet" };
const XLM = newUuid();
const XLM_MAINNET = newUuid();
const USER = newUuid();

let database: TestDatabase;
let app: AppDatabase;
let system: SystemDatabase;
let a: TenantData;
let b: TenantData;

const bytes = (length: number) => new Uint8Array(randomBytes(length));
const publicId = () => randomBytes(6).toString("base64url").replace(/[-_]/g, "x").slice(0, 8);

function exceptionRow(tenant: TenantPrincipal, overrides: Insert<typeof exceptions> = {}) {
  return {
    id: newUuid(),
    ...tenant,
    type: "unmatched_deposit",
    severity: "warning",
    subjectType: "deposit",
    subjectId: newUuid(),
    title: "Deposit with unknown routing id",
    dedupeKey: `unmatched:${newUuid()}`,
    ...overrides,
  } satisfies typeof exceptions.$inferInsert;
}

function apiKeyRow(tenant: TenantPrincipal, overrides: Insert<typeof apiKeys> = {}) {
  return {
    id: newUuid(),
    ...tenant,
    name: "Backend",
    prefix: `ck_${tenant.environment === "mainnet" ? "live" : "test"}_${publicId()}`,
    secretHash: bytes(32),
    pepperVersion: 1,
    last4: "kP3d",
    permissions: ["deposits:read"],
    createdBy: USER,
    ...overrides,
  } satisfies typeof apiKeys.$inferInsert;
}

function endpointRow(tenant: TenantPrincipal, overrides: Insert<typeof webhookEndpoints> = {}) {
  return {
    id: newUuid(),
    ...tenant,
    url: "https://merchant.example/webhooks/centrava",
    secretCiphertext: bytes(60),
    createdBy: USER,
    ...overrides,
  } satisfies typeof webhookEndpoints.$inferInsert;
}

function eventRow(tenant: TenantPrincipal, overrides: Insert<typeof outboxEvents> = {}) {
  const id = newUuid();
  return {
    id,
    ...tenant,
    type: "deposit.credited",
    eventKey: `deposit.credited:${id}`,
    apiVersion: "2026-12-15",
    payload: { object: { id: "dep_x", amount: "1250000000" } },
    ...overrides,
  } satisfies typeof outboxEvents.$inferInsert;
}

function runRow(tenant: TenantPrincipal, overrides: Insert<typeof reconciliationRuns> = {}) {
  return {
    id: newUuid(),
    ...tenant,
    requestedByType: "system",
    ...overrides,
  } satisfies typeof reconciliationRuns.$inferInsert;
}

/** R1 for the worked example: the chain and the vault both hold 120. */
function itemRow(tenant: TenantPrincipal, runId: string, overrides: Insert<typeof reconciliationItems> = {}) {
  return {
    id: newUuid(),
    ...tenant,
    runId,
    destinationId: a.destination.id,
    assetId: XLM,
    snapshotLedger: 10,
    onchainBalance: rawAmount(120n),
    ledgerVaultBalance: rawAmount(120n),
    suspenseTotal: rawAmount(0n),
    unclassifiedOutflowTotal: rawAmount(0n),
    ...overrides,
  } satisfies typeof reconciliationItems.$inferInsert;
}

/** R2 for one asset: two vaults hold 100 + 60, owed to customers who paid into both. */
function assetCheckRow(
  tenant: TenantPrincipal,
  runId: string,
  overrides: Insert<typeof reconciliationAssetChecks> = {},
) {
  return {
    id: newUuid(),
    ...tenant,
    runId,
    assetId: XLM,
    snapshotLedger: 10,
    vaultHoldingsTotal: rawAmount(160n),
    customerLiabilityTotal: rawAmount(-150n),
    suspenseTotal: rawAmount(-40n),
    unclassifiedOutflowTotal: rawAmount(30n),
    treasuryOutTotal: rawAmount(0n),
    adjustmentsTotal: rawAmount(0n),
    ...overrides,
  } satisfies typeof reconciliationAssetChecks.$inferInsert;
}

function auditRow(tenant: TenantPrincipal, overrides: Insert<typeof auditLogs> = {}) {
  return {
    id: newUuid(),
    orgId: tenant.orgId,
    environment: tenant.environment,
    actorType: "user",
    actorId: USER,
    actorLabel: "owner@example.com",
    action: "api_key.created",
    targetType: "api_key",
    targetId: newUuid(),
    requestId: "req_01",
    ip: "203.0.113.7",
    ...overrides,
  } satisfies typeof auditLogs.$inferInsert;
}

async function rawQuery(url: string, text: string, values: unknown[] = []): Promise<pg.QueryResult> {
  const client = new pg.Client({ connectionString: url });
  await client.connect();
  try {
    await client.query("select set_config('app.org_id', $1, false), set_config('app.environment', 'testnet', false)", [
      A.orgId,
    ]);
    return await client.query(text, values);
  } finally {
    await client.end();
  }
}

beforeAll(async () => {
  database = await startTestDatabase();
  await runMigrations(database.urls.owner);
  app = createAppDatabase({ url: database.urls.app, applicationName: "test-api" });
  system = createSystemDatabase({ url: database.urls.system, applicationName: "test-worker" });
  await insertOrganization(database, A.orgId, "org-a");
  await insertOrganization(database, B.orgId, "org-b");
  const native = { kind: "sac_native", code: "XLM", verified: true } as const;
  await insertAsset(database, { id: XLM, network: "stellar:testnet", ...native });
  await insertAsset(database, { id: XLM_MAINNET, network: "stellar:mainnet", ...native });
  a = await createTenantData(app, A, XLM);
  b = await createTenantData(app, B, XLM);
});

afterAll(async () => {
  await app?.close();
  await system?.close();
  await database?.stop();
});

describe("exceptions", () => {
  it("one open exception per problem: repeats are refused until it is closed", async () => {
    const dedupeKey = "unmatched:dest-1:routing-77";
    const first = exceptionRow(A, { dedupeKey });
    await system.systemTx((tx) => tx.insert(exceptions).values(first));
    await expectPgError(
      system.systemTx((tx) => tx.insert(exceptions).values(exceptionRow(A, { dedupeKey }))),
      UNIQUE,
      /exceptions_dedupe_unique/,
    );
    // Another tenant can have the same key.
    await system.systemTx((tx) => tx.insert(exceptions).values(exceptionRow(B, { dedupeKey })));
    // Closing it through the API, with a note, allows a new one.
    await app.tenantTx(A, async (tx) => {
      await tx
        .update(exceptions)
        .set({ status: "resolved", resolvedAt: new Date(), resolvedBy: USER, resolutionNote: "refunded" })
        .where(eq(exceptions.id, first.id));
      await tx.insert(exceptionEvents).values({
        id: newUuid(),
        ...A,
        exceptionId: first.id,
        actorType: "user",
        actorId: USER,
        action: "status_changed",
        status: "resolved",
        note: "refunded",
      });
    });
    await system.systemTx((tx) => tx.insert(exceptions).values(exceptionRow(A, { dedupeKey })));
  });

  it.each<[string, Insert<typeof exceptions>, RegExp]>([
    ["resolved without a time", { status: "resolved", resolutionNote: "x" }, /resolution_check/],
    ["resolved without a note", { status: "dismissed", resolvedAt: new Date() }, /resolution_check/],
    ["a resolution time while open", { resolvedAt: new Date(), resolutionNote: "x" }, /resolution_check/],
    ["half a subject", { subjectId: null }, /subject_check/],
    ["details that are not an object", { details: [1] as unknown as Record<string, unknown> }, /details_check/],
    ["a blank title", { title: " " }, /title_check/],
  ])("reject %s", async (_name, overrides, constraint) => {
    await expectPgError(
      system.systemTx((tx) => tx.insert(exceptions).values(exceptionRow(A, overrides))),
      CHECK,
      constraint,
    );
  });

  it("the trail is append-only and needs a note for comments", async () => {
    const exception = exceptionRow(A);
    await system.systemTx((tx) => tx.insert(exceptions).values(exception));
    const event = (overrides: Insert<typeof exceptionEvents>) => ({
      id: newUuid(),
      ...A,
      exceptionId: exception.id,
      actorType: "system" as const,
      action: "opened" as const,
      ...overrides,
    });
    await system.systemTx((tx) => tx.insert(exceptionEvents).values(event({})));
    await expectPgError(
      app.tenantTx(A, (tx) => tx.insert(exceptionEvents).values(event({ action: "commented" }))),
      CHECK,
      /exception_events_note_check/,
    );
    await expectPgError(
      app.tenantTx(A, (tx) => tx.insert(exceptionEvents).values(event({ action: "status_changed" }))),
      CHECK,
      /exception_events_status_check/,
    );
    await expectPgError(
      app.tenantTx(B, (tx) => tx.insert(exceptionEvents).values({ ...event({}), ...B })),
      FOREIGN_KEY,
      /exception_events_exception_fk/,
    );
  });

  it("the API cannot open exceptions or change what they are about", async () => {
    await expectPgError(
      app.tenantTx(A, (tx) => tx.insert(exceptions).values(exceptionRow(A))),
      DENIED,
      /permission denied for table exceptions/,
    );
    await expectPgError(
      app.tenantTx(A, (tx) => tx.execute(sql`update exceptions set severity = 'info'`)),
      DENIED,
      /permission denied/,
    );
  });
});

describe("reconciliation", () => {
  it("the database computes each item's diff and status from the stored balances (R1)", async () => {
    const runs = [runRow(A), runRow(A)] as const;
    const matched = itemRow(A, runs[0].id);
    // The chain shows 50 less than the ledger expects.
    const exception = exceptionRow(A, { type: "reconciliation_discrepancy", dedupeKey: `test:${newUuid()}` });
    const missing = itemRow(A, runs[1].id, { onchainBalance: rawAmount(70n), exceptionId: exception.id });
    await system.systemTx(async (tx) => {
      await tx.insert(exceptions).values(exception);
      await tx.insert(reconciliationRuns).values([...runs]);
      await tx.insert(reconciliationItems).values([matched, missing]);
    });
    const rows = await system.systemTx((tx) => tx.select().from(reconciliationItems));
    const byId = (id: string) => rows.find((row) => row.id === id);
    expect(byId(matched.id)).toMatchObject({ diff: 0n, status: "matched" });
    expect(byId(missing.id)).toMatchObject({ diff: -50n, status: "discrepancy" });
  });

  it("the database checks the accounting identity per asset (R2)", async () => {
    const run = runRow(A);
    const other = runRow(A);
    const holds = assetCheckRow(A, run.id);
    const exception = exceptionRow(A, { type: "reconciliation_discrepancy", dedupeKey: `test:${newUuid()}` });
    const broken = assetCheckRow(A, other.id, { suspenseTotal: rawAmount(-41n), exceptionId: exception.id });
    await system.systemTx(async (tx) => {
      await tx.insert(exceptions).values(exception);
      await tx.insert(reconciliationRuns).values([run, other]);
      await tx.insert(reconciliationAssetChecks).values([holds, broken]);
    });
    const rows = await system.systemTx((tx) => tx.select().from(reconciliationAssetChecks));
    expect(rows.find((row) => row.id === holds.id)).toMatchObject({ identityImbalance: 0n, identityOk: true });
    expect(rows.find((row) => row.id === broken.id)).toMatchObject({ identityImbalance: -1n, identityOk: false });
    await expectPgError(
      system.systemTx((tx) => tx.insert(reconciliationAssetChecks).values(assetCheckRow(A, run.id))),
      UNIQUE,
      /reconciliation_asset_checks_scope_unique/,
    );
    for (const url of [database.urls.owner, database.urls.superuser]) {
      await expect(
        rawQuery(url, "update reconciliation_asset_checks set suspense_total = 0 where id = $1", [broken.id]),
      ).rejects.toThrow(/rows are immutable/);
    }
    await expect(
      rawQuery(
        database.urls.system,
        `insert into reconciliation_asset_checks (id, org_id, environment, run_id, asset_id, snapshot_ledger,
          vault_holdings_total, customer_liability_total, suspense_total, unclassified_outflow_total,
          treasury_out_total, adjustments_total, identity_ok)
          values ($1, $2, 'testnet', $3, $4, 1, 1, 0, 0, 0, 0, 0, true)`,
        [newUuid(), A.orgId, run.id, XLM],
      ),
    ).rejects.toThrow(/cannot insert a non-DEFAULT value into column "identity_ok"/);
    await expectPgError(
      app.tenantTx(A, (tx) =>
        tx.insert(reconciliationAssetChecks).values(assetCheckRow(A, run.id, { assetId: newUuid() })),
      ),
      DENIED,
      /permission denied/,
    );
  });

  it("a result that differs names its exception, and one that matches has none", async () => {
    const run = runRow(A);
    const [exception, foreign] = [exceptionRow(A), exceptionRow(B)];
    await system.systemTx(async (tx) => {
      await tx.insert(reconciliationRuns).values(run);
      await tx.insert(exceptions).values([exception, foreign]);
    });
    const differs = { onchainBalance: rawAmount(70n) };
    const broken = { suspenseTotal: rawAmount(-41n) };
    for (const [row, constraint] of [
      [itemRow(A, run.id, differs), /reconciliation_items_exception_check/],
      [itemRow(A, run.id, { exceptionId: exception.id }), /reconciliation_items_exception_check/],
    ] as const) {
      await expectPgError(
        system.systemTx((tx) => tx.insert(reconciliationItems).values(row)),
        CHECK,
        constraint,
      );
    }
    await expectPgError(
      system.systemTx((tx) => tx.insert(reconciliationAssetChecks).values(assetCheckRow(A, run.id, broken))),
      CHECK,
      /reconciliation_asset_checks_exception_check/,
    );
    await expectPgError(
      system.systemTx((tx) =>
        tx.insert(reconciliationItems).values(itemRow(A, run.id, { ...differs, exceptionId: foreign.id })),
      ),
      FOREIGN_KEY,
      /reconciliation_items_exception_fk/,
    );
  });

  it("cannot be told a computed value", async () => {
    const run = runRow(A);
    await system.systemTx((tx) => tx.insert(reconciliationRuns).values(run));
    await expect(
      rawQuery(
        database.urls.system,
        `insert into reconciliation_items (id, org_id, environment, run_id, destination_id, asset_id, snapshot_ledger,
          onchain_balance, ledger_vault_balance, suspense_total, unclassified_outflow_total, status)
          values ($1, $2, 'testnet', $3, $4, $5, 1, 70, 120, 0, 0, 'matched')`,
        [newUuid(), A.orgId, run.id, a.destination.id, XLM],
      ),
    ).rejects.toThrow(/cannot insert a non-DEFAULT value into column "status"/);
  });

  it("a run changes while running and is frozen once finished; items never change", async () => {
    const run = runRow(A);
    const item = itemRow(A, run.id);
    await system.systemTx(async (tx) => {
      await tx.insert(reconciliationRuns).values(run);
      await tx.insert(reconciliationItems).values(item);
      await tx
        .update(reconciliationRuns)
        .set({ status: "matched", snapshotLedger: 10, finishedAt: new Date() })
        .where(eq(reconciliationRuns.id, run.id));
    });
    await expect(
      rawQuery(database.urls.system, "update reconciliation_runs set status = 'discrepancy' where id = $1", [run.id]),
    ).rejects.toThrow(/is finished and cannot change/);
    for (const url of [database.urls.owner, database.urls.superuser]) {
      await expect(
        rawQuery(url, "update reconciliation_items set onchain_balance = 1 where id = $1", [item.id]),
      ).rejects.toThrow(/rows are immutable/);
      await expect(rawQuery(url, "delete from reconciliation_runs where id = $1", [run.id])).rejects.toThrow(
        /cannot change/,
      );
    }
  });

  it.each<[string, Insert<typeof reconciliationRuns>, RegExp]>([
    ["finished while running", { finishedAt: new Date() }, /finished_check/],
    ["matched without a snapshot ledger", { status: "matched", finishedAt: new Date() }, /finished_check/],
    ["a person without an ID", { requestedByType: "user" }, /requested_by_check/],
    ["failed without a reason", { status: "failed", finishedAt: new Date() }, /status_reason_check/],
    ["a reason while running", { statusReason: "indexer_behind" }, /status_reason_check/],
    [
      "an unknown reason",
      { status: "failed", finishedAt: new Date(), statusReason: "because" as never },
      /status_reason_check/,
    ],
    [
      "a lease after the end",
      { status: "failed", finishedAt: new Date(), statusReason: "internal_error", leaseExpiresAt: new Date() },
      /lease_check/,
    ],
  ])("runs reject %s", async (_name, overrides, constraint) => {
    await expectPgError(
      system.systemTx((tx) => tx.insert(reconciliationRuns).values(runRow(A, overrides))),
      CHECK,
      constraint,
    );
  });

  it("items refuse a negative on-chain balance, an asset not on the allow-list and a second row per asset", async () => {
    const run = runRow(A);
    await system.systemTx((tx) => tx.insert(reconciliationRuns).values(run));
    await expectPgError(
      system.systemTx((tx) =>
        tx
          .insert(reconciliationItems)
          .values(itemRow(A, run.id, { onchainBalance: rawAmount(-1n), ledgerVaultBalance: rawAmount(-1n) })),
      ),
      CHECK,
      /onchain_check/,
    );
    await expectPgError(
      system.systemTx((tx) => tx.insert(reconciliationItems).values(itemRow(A, run.id, { assetId: XLM_MAINNET }))),
      FOREIGN_KEY,
      /reconciliation_items_allowed_asset_fk/,
    );
    // Another tenant's destination, even with an asset allow-listed for it.
    await expectPgError(
      system.systemTx((tx) =>
        tx.insert(reconciliationItems).values(itemRow(A, run.id, { destinationId: b.destination.id })),
      ),
      FOREIGN_KEY,
      /reconciliation_items_destination_fk/,
    );
    await system.systemTx((tx) => tx.insert(reconciliationItems).values(itemRow(A, run.id)));
    await expectPgError(
      system.systemTx((tx) => tx.insert(reconciliationItems).values(itemRow(A, run.id))),
      UNIQUE,
      /reconciliation_items_scope_unique/,
    );
  });
});

describe("API keys", () => {
  it("a test key can never be a mainnet key, and prefixes are unique", async () => {
    const key = apiKeyRow(A);
    await app.tenantTx(A, (tx) => tx.insert(apiKeys).values(key));
    await expectPgError(
      app.tenantTx(A_MAINNET, (tx) =>
        tx.insert(apiKeys).values(apiKeyRow(A_MAINNET, { prefix: `ck_test_${publicId()}` })),
      ),
      CHECK,
      /api_keys_prefix_check/,
    );
    await expectPgError(
      app.tenantTx(A, (tx) => tx.insert(apiKeys).values(apiKeyRow(A, { prefix: `ck_live_${publicId()}` }))),
      CHECK,
      /api_keys_prefix_check/,
    );
    await expectPgError(
      app.tenantTx(B, (tx) => tx.insert(apiKeys).values(apiKeyRow(B, { prefix: key.prefix }))),
      UNIQUE,
      /api_keys_prefix_unique/,
    );
  });

  it.each<[string, Insert<typeof apiKeys>, RegExp]>([
    ["a hash that is not 32 bytes", { secretHash: bytes(16) }, /secret_hash_check/],
    ["no permissions", { permissions: [] }, /permissions_check/],
    ["a revocation without who", { revokedAt: new Date() }, /revoked_check/],
    ["an expiry in the past", { expiresAt: new Date("2000-01-01T00:00:00Z") }, /expires_check/],
    ["a malformed prefix", { prefix: "ck_test_short" }, /prefix_check/],
  ])("reject %s", async (_name, overrides, constraint) => {
    await expectPgError(
      app.tenantTx(A, (tx) => tx.insert(apiKeys).values(apiKeyRow(A, overrides))),
      CHECK,
      constraint,
    );
  });

  it("no service role can read the secret hash", async () => {
    await expect(rawQuery(database.urls.app, "select secret_hash from api_keys")).rejects.toThrow(/permission denied/);
    await expect(rawQuery(database.urls.app, "select * from api_keys")).rejects.toThrow(/permission denied/);
    const listed = await app.tenantTx(A, (tx) =>
      tx.select({ prefix: apiKeys.prefix, last4: apiKeys.last4 }).from(apiKeys),
    );
    expect(listed.length).toBeGreaterThan(0);
    await expect(rawQuery(database.urls.system, "select prefix from api_keys")).rejects.toThrow(/permission denied/);
  });

  it("the API can revoke a key but not change its tenant, prefix or permissions", async () => {
    const key = apiKeyRow(A);
    await app.tenantTx(A, async (tx) => {
      await tx.insert(apiKeys).values(key);
      await tx.update(apiKeys).set({ revokedAt: new Date(), revokedBy: USER }).where(eq(apiKeys.id, key.id));
    });
    for (const statement of [
      "update api_keys set permissions = '{\"*\"}'",
      "update api_keys set prefix = 'ck_test_aaaaaaaa'",
      "update api_keys set environment = 'mainnet'",
      "update api_keys set secret_hash = '\\x00'",
      "delete from api_keys",
    ]) {
      await expectPgError(
        app.tenantTx(A, (tx) => tx.execute(sql.raw(statement))),
        DENIED,
        /permission denied/,
      );
    }
  });
});

describe("webhooks and the outbox", () => {
  it("endpoints need https, except plain http on testnet", async () => {
    await app.tenantTx(A, (tx) =>
      tx.insert(webhookEndpoints).values(endpointRow(A, { url: "http://localhost:4300/hook" })),
    );
    await expectPgError(
      app.tenantTx(A_MAINNET, (tx) =>
        tx.insert(webhookEndpoints).values(endpointRow(A_MAINNET, { url: "http://merchant.example/hook" })),
      ),
      CHECK,
      /webhook_endpoints_url_check/,
    );
    for (const url of ["ftp://merchant.example", "https://", "https://a b", `https://${"a".repeat(2050)}`]) {
      await expectPgError(
        app.tenantTx(A, (tx) => tx.insert(webhookEndpoints).values(endpointRow(A, { url }))),
        CHECK,
        /webhook_endpoints_url_check/,
      );
    }
  });

  it("the API can store and rotate a secret but never read it; the worker can", async () => {
    const endpoint = endpointRow(A);
    await app.tenantTx(A, async (tx) => {
      await tx.insert(webhookEndpoints).values(endpoint);
      await tx
        .update(webhookEndpoints)
        .set({
          secretCiphertext: bytes(60),
          previousSecretCiphertext: endpoint.secretCiphertext,
          previousSecretExpiresAt: new Date(Date.now() + 86_400_000),
        })
        .where(eq(webhookEndpoints.id, endpoint.id));
    });
    await expect(rawQuery(database.urls.app, "select secret_ciphertext from webhook_endpoints")).rejects.toThrow(
      /permission denied/,
    );
    const [row] = await system.systemTx((tx) =>
      tx
        .select({ secret: webhookEndpoints.secretCiphertext })
        .from(webhookEndpoints)
        .where(eq(webhookEndpoints.id, endpoint.id)),
    );
    expect(row?.secret).toBeInstanceOf(Uint8Array);
    expect(row?.secret.length).toBe(60);
  });

  it("an event is created once per key and never changes", async () => {
    const event = eventRow(A);
    await system.systemTx((tx) => tx.insert(outboxEvents).values(event));
    const replay = await system.systemTx((tx) =>
      tx
        .insert(outboxEvents)
        .values(eventRow(A, { eventKey: event.eventKey }))
        .onConflictDoNothing()
        .returning(),
    );
    expect(replay).toEqual([]);
    for (const url of [database.urls.owner, database.urls.superuser]) {
      await expect(rawQuery(url, "update outbox_events set payload = '{}' where id = $1", [event.id])).rejects.toThrow(
        /rows are immutable/,
      );
    }
  });

  it.each<[string, Insert<typeof outboxEvents>, RegExp]>([
    ["a malformed type", { type: "Deposit Credited" }, /type_check/],
    ["a malformed API version", { apiVersion: "v1" }, /api_version_check/],
    ["a payload over 64 KB", { payload: { blob: "x".repeat(70_000) } }, /payload_check/],
  ])("events reject %s", async (_name, overrides, constraint) => {
    await expectPgError(
      system.systemTx((tx) => tx.insert(outboxEvents).values(eventRow(A, overrides))),
      CHECK,
      constraint,
    );
  });

  it("deliveries join an event and an endpoint of the same tenant, once, and record their attempts", async () => {
    const event = eventRow(A);
    const endpoint = endpointRow(A);
    const foreignEndpoint = endpointRow(B);
    await app.tenantTx(A, (tx) => tx.insert(webhookEndpoints).values(endpoint));
    await app.tenantTx(B, (tx) => tx.insert(webhookEndpoints).values(foreignEndpoint));
    const delivery = {
      id: newUuid(),
      ...A,
      eventId: event.id,
      endpointId: endpoint.id,
      nextAttemptAt: new Date(),
    } satisfies typeof webhookDeliveries.$inferInsert;
    await system.systemTx(async (tx) => {
      await tx.insert(outboxEvents).values(event);
      await tx.insert(webhookDeliveries).values(delivery);
      await tx.insert(webhookAttempts).values({
        id: newUuid(),
        ...A,
        deliveryId: delivery.id,
        attemptNumber: 1,
        durationMs: 120,
        responseStatus: 503,
        responseBodyExcerpt: "unavailable",
      });
      await tx
        .update(webhookDeliveries)
        .set({ status: "failed_retrying", attemptCount: 1, lastAttemptAt: new Date() })
        .where(eq(webhookDeliveries.id, delivery.id));
    });
    await expectPgError(
      system.systemTx((tx) => tx.insert(webhookDeliveries).values({ ...delivery, id: newUuid() })),
      UNIQUE,
      /webhook_deliveries_event_endpoint_unique/,
    );
    await expectPgError(
      system.systemTx((tx) =>
        tx.insert(webhookDeliveries).values({ ...delivery, id: newUuid(), endpointId: foreignEndpoint.id }),
      ),
      FOREIGN_KEY,
      /webhook_deliveries_endpoint_fk/,
    );
    await expectPgError(
      system.systemTx((tx) =>
        tx.insert(webhookAttempts).values({
          id: newUuid(),
          ...A,
          deliveryId: delivery.id,
          attemptNumber: 2,
          durationMs: 5,
        }),
      ),
      CHECK,
      /webhook_attempts_result_check/,
    );
    await expectPgError(
      system.systemTx((tx) =>
        tx.update(webhookDeliveries).set({ status: "succeeded" }).where(eq(webhookDeliveries.id, delivery.id)),
      ),
      CHECK,
      /webhook_deliveries_schedule_check/,
    );
  });
});

describe("idempotency keys", () => {
  const keyRow = (tenant: TenantPrincipal, overrides: Insert<typeof idempotencyKeys> = {}) =>
    ({
      ...tenant,
      key: "a1b2c3",
      requestFingerprint: bytes(32),
      method: "POST",
      path: "/v1/deposit-addresses",
      ...overrides,
    }) satisfies typeof idempotencyKeys.$inferInsert;

  it("are unique per tenant: a concurrent duplicate is refused, another tenant may reuse the key", async () => {
    const results = await Promise.allSettled(
      Array.from({ length: 5 }, () => app.tenantTx(A, (tx) => tx.insert(idempotencyKeys).values(keyRow(A)))),
    );
    expect(results.filter((result) => result.status === "fulfilled")).toHaveLength(1);
    await app.tenantTx(B, (tx) => tx.insert(idempotencyKeys).values(keyRow(B)));
    await app.tenantTx(A_MAINNET, (tx) => tx.insert(idempotencyKeys).values(keyRow(A_MAINNET)));
  });

  it("store the response when completed, and expire after 24 hours", async () => {
    const [row] = await app.tenantTx(A, async (tx) => {
      await tx.insert(idempotencyKeys).values(keyRow(A, { key: "k-2" }));
      return tx
        .update(idempotencyKeys)
        .set({ status: "completed", responseStatus: 201, responseBody: { id: "addr_x" } })
        .where(eq(idempotencyKeys.key, "k-2"))
        .returning({ createdAt: idempotencyKeys.createdAt, expiresAt: idempotencyKeys.expiresAt });
    });
    expect((row?.expiresAt.getTime() ?? 0) - (row?.createdAt.getTime() ?? 0)).toBe(24 * 3_600_000);
    await expectPgError(
      app.tenantTx(A, (tx) => tx.insert(idempotencyKeys).values(keyRow(A, { key: "k-3", status: "completed" }))),
      CHECK,
      /completed_check/,
    );
    await expectPgError(
      app.tenantTx(A, (tx) => tx.insert(idempotencyKeys).values(keyRow(A, { key: "k-4", method: "GET" }))),
      CHECK,
      /method_check/,
    );
  });

  it("only the worker may delete them", async () => {
    await expectPgError(
      app.tenantTx(A, (tx) => tx.execute(sql`delete from idempotency_keys`)),
      DENIED,
      /permission denied/,
    );
    const removed = await system.systemTx((tx) =>
      tx.execute(sql`delete from idempotency_keys where expires_at < now() + interval '25 hours'`),
    );
    expect(removed.rowCount).toBeGreaterThan(0);
  });
});

describe("audit log", () => {
  it("is append-only for everyone", async () => {
    const entry = auditRow(A);
    await app.tenantTx(A, (tx) => tx.insert(auditLogs).values(entry));
    for (const statement of ["update audit_logs set action = 'x.y'", "delete from audit_logs"]) {
      await expectPgError(
        app.tenantTx(A, (tx) => tx.execute(sql.raw(statement))),
        DENIED,
        /permission denied/,
      );
      await expectPgError(
        system.systemTx((tx) => tx.execute(sql.raw(statement))),
        DENIED,
        /permission denied/,
      );
      for (const url of [database.urls.owner, database.urls.superuser]) {
        await expect(rawQuery(url, statement)).rejects.toThrow(/rows are immutable/);
      }
    }
    for (const url of [database.urls.owner, database.urls.superuser]) {
      await expect(rawQuery(url, "truncate audit_logs")).rejects.toThrow(/rows are immutable/);
    }
  });

  it("organization-wide entries are visible in both environments, others only in their own", async () => {
    const orgWide = auditRow(A, { environment: null, action: "member.role_changed" });
    const mainnetOnly = auditRow(A_MAINNET);
    await app.tenantTx(A, (tx) => tx.insert(auditLogs).values(orgWide));
    await app.tenantTx(A_MAINNET, (tx) => tx.insert(auditLogs).values(mainnetOnly));
    const seen = async (tenant: TenantPrincipal) =>
      (await app.tenantTx(tenant, (tx) => tx.select({ id: auditLogs.id }).from(auditLogs))).map((row) => row.id);
    expect(await seen(A)).toContain(orgWide.id);
    expect(await seen(A)).not.toContain(mainnetOnly.id);
    expect(await seen(A_MAINNET)).toEqual(expect.arrayContaining([orgWide.id, mainnetOnly.id]));
    expect(await seen(B)).not.toContain(orgWide.id);
  });

  it.each<[string, Insert<typeof auditLogs>, RegExp]>([
    ["a malformed action", { action: "Created Key" }, /action_check/],
    ["a target ID without a type", { targetType: null }, /target_check/],
    ["a system actor with an ID", { actorType: "system" }, /actor_check/],
  ])("rejects %s", async (_name, overrides, constraint) => {
    await expectPgError(
      app.tenantTx(A, (tx) => tx.insert(auditLogs).values(auditRow(A, overrides))),
      CHECK,
      constraint,
    );
  });

  it("the readonly role cannot read it (IP addresses)", async () => {
    const { rows } = await rawQuery(
      database.urls.superuser,
      "select has_table_privilege('centrava_readonly', 'audit_logs', 'SELECT') as reads",
    );
    expect(rows[0]?.reads).toBe(false);
  });
});

describe("tenant isolation", () => {
  it("each tenant sees only its own rows in every new table", async () => {
    // Give tenant B one row in each table, so that "sees nothing of B" is a real check.
    const exception = exceptionRow(B);
    const run = runRow(B);
    const event = eventRow(B);
    const endpoint = endpointRow(B, { url: "https://b.example/hook" });
    const delivery = { id: newUuid(), ...B, eventId: event.id, endpointId: endpoint.id, nextAttemptAt: new Date() };
    await app.tenantTx(B, async (tx) => {
      await tx.insert(apiKeys).values(apiKeyRow(B));
      await tx.insert(webhookEndpoints).values(endpoint);
      await tx.insert(auditLogs).values(auditRow(B));
      await tx.insert(idempotencyKeys).values({
        ...B,
        key: "isolation",
        requestFingerprint: bytes(32),
        method: "POST",
        path: "/v1/customers",
      });
    });
    // An earlier test removed A's idempotency keys.
    await app.tenantTx(A, (tx) =>
      tx
        .insert(idempotencyKeys)
        .values({ ...A, key: "isolation", requestFingerprint: bytes(32), method: "POST", path: "/v1/customers" }),
    );
    await system.systemTx(async (tx) => {
      await tx.insert(exceptions).values(exception);
      await tx
        .insert(exceptionEvents)
        .values({ id: newUuid(), ...B, exceptionId: exception.id, actorType: "system", action: "opened" });
      await tx.insert(reconciliationRuns).values(run);
      await tx.insert(reconciliationItems).values(itemRow(B, run.id, { destinationId: b.destination.id }));
      await tx.insert(reconciliationAssetChecks).values(assetCheckRow(B, run.id));
      await tx.insert(outboxEvents).values(event);
      await tx.insert(webhookDeliveries).values(delivery);
      await tx.insert(webhookAttempts).values({
        id: newUuid(),
        ...B,
        deliveryId: delivery.id,
        attemptNumber: 1,
        durationMs: 1,
        errorCode: "timeout",
      });
    });

    const tables = {
      exceptions,
      exceptionEvents,
      reconciliationRuns,
      reconciliationItems,
      reconciliationAssetChecks,
      apiKeys,
      webhookEndpoints,
      outboxEvents,
      webhookDeliveries,
      webhookAttempts,
      idempotencyKeys,
      auditLogs,
    } as const;
    for (const [name, table] of Object.entries(tables)) {
      for (const tenant of [A, B]) {
        const rows = await app.tenantTx(tenant, (tx) =>
          tx.select({ orgId: table.orgId, environment: table.environment }).from(table),
        );
        expect(rows.length, `${name} as ${tenant.orgId === A.orgId ? "A" : "B"}`).toBeGreaterThan(0);
        expect(
          rows.every(
            (row) => row.orgId === tenant.orgId && (row.environment ?? tenant.environment) === tenant.environment,
          ),
          name,
        ).toBe(true);
      }
    }
  });

  it("the API cannot write into another tenant", async () => {
    await expectPgError(
      app.tenantTx(A, (tx) => tx.insert(auditLogs).values(auditRow(B))),
      DENIED,
      /row-level security/,
    );
    await expectPgError(
      app.tenantTx(A, (tx) => tx.insert(outboxEvents).values(eventRow(B))),
      DENIED,
      /row-level security/,
    );
  });
});
