// The API's side of exceptions, the event log and the indexer status (P5-T11) against a real
// PostgreSQL: filters and trails under row-level security, the closing rule the database enforces,
// events of the tenant only, and `indexer_status()`, which shows the API one aggregate per network
// and nothing about streams or tenants.
import { newUuid, type Uuid } from "@centrava/core";
import { eq } from "drizzle-orm";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { findEvent, insertEvent, listEvents } from "../../src/events.js";
import {
  appendExceptionEvent,
  exceptionSubject,
  findException,
  listExceptions,
  loadExceptionTrails,
  openException,
  setExceptionStatus,
} from "../../src/exceptions.js";
import { PLATFORM_ORGANIZATION_ID } from "../../src/indexer/halt.js";
import { resumeStream } from "../../src/indexer/resume.js";
import { readIndexerStatus } from "../../src/indexer/status.js";
import { ensureLiveStream } from "../../src/indexer/streams.js";
import { assignDestinations } from "../../src/indexer/watches.js";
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
import { chainEventRow, destinationRow } from "../factories.js";
import { startTestDatabase, type TestDatabase } from "../support/postgres.js";
import { insertOrganization } from "../support/tenants.js";

const { chainEvents, destinations, indexerStreams } = schema;

const TENANT: TenantPrincipal = { orgId: newUuid(), environment: "testnet" };
const OTHER: TenantPrincipal = { orgId: newUuid(), environment: "testnet" };

let database: TestDatabase;
let system: SystemDatabase;
let app: AppDatabase;

const read = <T>(tenant: TenantPrincipal, fn: (tx: Tx) => Promise<T>) => app.tenantTx(tenant, fn);

/** Opens an exception the way the processor does (system role). */
function open(tenant: TenantPrincipal, overrides: Partial<Parameters<typeof openException>[1]> = {}) {
  return system.systemTx((tx) =>
    openException(tx, {
      ...tenant,
      type: "unmatched_deposit",
      severity: "warning",
      title: "Deposit could not be attributed",
      details: { reason: "unknown_routing_id" },
      dedupeKey: `test:${newUuid()}`,
      ...overrides,
    }),
  );
}

beforeAll(async () => {
  database = await startTestDatabase();
  await runMigrations(database.urls.owner);
  system = createSystemDatabase({ url: database.urls.system, applicationName: "test-system", max: 2 });
  app = createAppDatabase({ url: database.urls.app, applicationName: "test-api", max: 2 });
  await insertOrganization(database, TENANT.orgId, "org-operations");
  await insertOrganization(database, OTHER.orgId, "org-operations-other");
});

afterAll(async () => {
  await app?.close();
  await system?.close();
  await database?.stop();
});

describe("exceptions", () => {
  it("lists with filters, newest first, and hides other tenants' exceptions", async () => {
    const deposit = newUuid();
    const first = await open(TENANT, { subject: { type: "deposit", id: deposit } });
    const second = await open(TENANT, { type: "clawback", severity: "critical" });
    const theirs = await open(OTHER);
    expect(first).toMatchObject({ inserted: true, openedAt: expect.any(Date) });

    const all = await read(TENANT, (tx) => listExceptions(tx, { limit: 10 }));
    expect(all.exceptions.map((e) => e.id)).toEqual([second.id, first.id]);
    expect(all.exceptions[1]).toMatchObject({
      environment: "testnet",
      type: "unmatched_deposit",
      severity: "warning",
      status: "open",
      subjectType: "deposit",
      subjectId: deposit,
      title: "Deposit could not be attributed",
      details: { reason: "unknown_routing_id" },
      resolvedAt: null,
      resolutionNote: null,
    });
    const ids = async (filters: Omit<Parameters<typeof listExceptions>[1], "limit">) =>
      (await read(TENANT, (tx) => listExceptions(tx, { limit: 10, ...filters }))).exceptions.map((e) => e.id);
    expect(await ids({ type: "clawback" })).toEqual([second.id]);
    expect(await ids({ severity: "warning" })).toEqual([first.id]);
    expect(await ids({ subject: { type: "deposit", id: deposit } })).toEqual([first.id]);
    expect(await ids({ statuses: ["resolved", "dismissed"] })).toEqual([]);
    expect(await ids({ statuses: ["open"], startingAfter: second.id })).toEqual([first.id]);
    expect(await ids({ openedGte: new Date(Date.now() + 60_000) })).toEqual([]);
    expect(await ids({ openedLt: new Date(Date.now() + 60_000) })).toEqual([second.id, first.id]);

    expect(await read(TENANT, (tx) => findException(tx, theirs.id))).toBeUndefined();
    expect((await read(TENANT, (tx) => loadExceptionTrails(tx, [theirs.id]))).size).toBe(0);
  });

  it("records status changes and notes in the trail, and closes only with a note", async () => {
    const { id } = await open(TENANT);
    const actor = newUuid();
    await read(TENANT, async (tx) => {
      await setExceptionStatus(tx, id, { status: "investigating", actorId: actor, note: null });
      await appendExceptionEvent(tx, {
        ...TENANT,
        exceptionId: id,
        actorType: "user",
        actorId: actor,
        action: "status_changed",
        status: "investigating",
        note: null,
      });
      await appendExceptionEvent(tx, {
        ...TENANT,
        exceptionId: id,
        actorType: "api_key",
        actorId: actor,
        action: "commented",
        status: null,
        note: "Asked the customer for the transaction hash",
      });
    });
    await expect(
      read(TENANT, (tx) => setExceptionStatus(tx, id, { status: "resolved", actorId: actor, note: null })),
    ).rejects.toThrow();
    const closed = await read(TENANT, (tx) =>
      setExceptionStatus(tx, id, { status: "resolved", actorId: actor, note: "Refunded on chain" }),
    );
    expect(closed).toMatchObject({
      status: "resolved",
      resolutionNote: "Refunded on chain",
      resolvedAt: expect.any(Date),
    });

    const trail = (await read(TENANT, (tx) => loadExceptionTrails(tx, [id]))).get(id);
    expect(trail?.map((e) => [e.action, e.actorType, e.status, e.note])).toEqual([
      ["opened", "system", null, null],
      ["status_changed", "user", "investigating", null],
      ["commented", "api_key", null, "Asked the customer for the transaction hash"],
    ]);

    const locked = await read(TENANT, (tx) => findException(tx, id, { lock: true }));
    expect(locked?.status).toBe("resolved");
  });

  it("maps subjects to public IDs and refuses unknown subject types", () => {
    const id = newUuid();
    expect(exceptionSubject("deposit", id).id).toMatch(/^dep_/);
    expect(exceptionSubject("outflow", id).id).toMatch(/^out_/);
    expect(exceptionSubject("chain_event", id).id).toMatch(/^cev_/);
    expect(() => exceptionSubject("toString", id)).toThrow(/no public ID prefix/);
  });
});

describe("event log", () => {
  it("lists the tenant's events newest first, by type and time", async () => {
    const write = (tenant: TenantPrincipal, type: string) =>
      read(tenant, async (tx) => {
        const id = newUuid();
        await insertEvent(tx, {
          id,
          ...tenant,
          type,
          eventKey: `${type}:${id}`,
          apiVersion: "2026-12-15",
          object: { id: "exc_x", object: "exception" },
        });
        return id;
      });
    const opened = await write(TENANT, "exception.opened");
    const resolved = await write(TENANT, "exception.resolved");
    const theirs = await write(OTHER, "exception.opened");

    const page = await read(TENANT, (tx) => listEvents(tx, { limit: 10 }));
    expect(page.events.map((e) => e.id)).toEqual([resolved, opened]);
    expect(page.events[0]).toMatchObject({
      environment: "testnet",
      type: "exception.resolved",
      apiVersion: "2026-12-15",
      payload: { object: { id: "exc_x", object: "exception" } },
    });
    const types = async (filters: Omit<Parameters<typeof listEvents>[1], "limit">) =>
      (await read(TENANT, (tx) => listEvents(tx, { limit: 10, ...filters }))).events.map((e) => e.id);
    expect(await types({ types: ["exception.opened"] })).toEqual([opened]);
    expect(await types({ types: ["exception.opened", "exception.resolved"] })).toEqual([resolved, opened]);
    expect(await types({ startingAfter: resolved })).toEqual([opened]);
    expect(await types({ createdGte: new Date(Date.now() + 60_000) })).toEqual([]);
    expect(await read(TENANT, (tx) => findEvent(tx, theirs))).toBeUndefined();
    expect((await read(OTHER, (tx) => findEvent(tx, theirs)))?.type).toBe("exception.opened");
  });
});

describe("indexer status", () => {
  const NETWORK = "stellar:mainnet" as const;

  it("aggregates the watched streams of the current epoch without exposing them", async () => {
    // Nothing yet: epoch 1, no watched stream.
    expect(await read(TENANT, (tx) => readIndexerStatus(tx, NETWORK))).toEqual({
      networkEpoch: 1,
      watchedStreams: 0,
      status: null,
      cursorLedger: null,
      pendingEvents: 0,
      updatedAt: null,
    });

    const mainnet: TenantPrincipal = { orgId: TENANT.orgId, environment: "mainnet" };
    const vaults = Array.from({ length: 6 }, () => destinationRow(mainnet, { network: NETWORK }));
    await read(mainnet, (tx) =>
      tx
        .insert(destinations)
        .values(vaults)
        .then(() => undefined),
    );
    for (const group of [0, 1, 2]) {
      await system.systemTx((tx) =>
        ensureLiveStream(tx, { network: NETWORK, networkEpoch: 1, destinationGroup: group }),
      );
    }
    await assignDestinations(system, NETWORK, 1); // five per stream: groups 0 and 1 watch, group 2 does not

    const streams = await system.systemTx((tx) =>
      tx.select().from(indexerStreams).where(eq(indexerStreams.network, NETWORK)),
    );
    const byGroup = new Map(streams.map((s) => [s.destinationGroup, s]));
    const move = (group: number, values: Partial<typeof indexerStreams.$inferInsert>) =>
      system.systemTx((tx) =>
        tx
          .update(indexerStreams)
          .set(values)
          .where(eq(indexerStreams.id, byGroup.get(group)?.id as string)),
      );
    expect((await read(TENANT, (tx) => readIndexerStatus(tx, NETWORK))).cursorLedger).toBeNull(); // not read yet

    await move(0, { cursor: "c0", cursorLedger: 500 });
    await move(1, { cursor: "c1", cursorLedger: 480 });
    await move(2, { cursor: "c2", cursorLedger: 1, status: "halted_error" }); // watches nothing: ignored
    const event = chainEventRow(byGroup.get(0)?.id as string, { network: NETWORK });
    await system.systemTx((tx) => tx.insert(chainEvents).values(event));

    const status = await read(TENANT, (tx) => readIndexerStatus(tx, NETWORK));
    expect(status).toMatchObject({
      networkEpoch: 1,
      watchedStreams: 2,
      status: "running",
      cursorLedger: 480,
      pendingEvents: 1,
    });
    expect(status.updatedAt).toBeInstanceOf(Date);

    await move(1, { status: "paused" });
    expect((await read(TENANT, (tx) => readIndexerStatus(tx, NETWORK))).status).toBe("paused");
    await move(0, { status: "halted_gap" });
    expect((await read(TENANT, (tx) => readIndexerStatus(tx, NETWORK))).status).toBe("halted_gap");

    // The API role still cannot read the streams themselves.
    await expect(
      read(TENANT, (tx) => tx.select({ status: indexerStreams.status }).from(indexerStreams)),
    ).rejects.toMatchObject({ cause: { code: "42501" } }); // permission denied
  });
});

describe("resuming a stream", () => {
  const NETWORK = "stellar:local" as const;
  const operator = newUuid() as Uuid;
  const resume = (reason = "RPC retention restored") =>
    resumeStream(system, {
      network: NETWORK,
      networkEpoch: 1,
      destinationGroup: 0,
      requestedBy: operator,
      actorLabel: "ops@example.com",
      reason,
    });

  it("sets a halted or paused stream running again with an audit entry, and refuses everything else", async () => {
    await expect(resume()).rejects.toMatchObject({ details: { reason: "stream_not_found" } });
    const stream = await system.systemTx((tx) =>
      ensureLiveStream(tx, { network: NETWORK, networkEpoch: 1, destinationGroup: 0 }),
    );
    const setStatus = (status: typeof indexerStreams.$inferSelect.status) =>
      system.systemTx((tx) => tx.update(indexerStreams).set({ status }).where(eq(indexerStreams.id, stream.id)));

    await expect(resume()).rejects.toMatchObject({ details: { reason: "not_stopped" } });
    await setStatus("halted_reset");
    await expect(resume()).rejects.toMatchObject({ details: { reason: "reset_needs_new_epoch" } });
    await setStatus("halted_gap");
    await expect(resume("  ")).rejects.toMatchObject({ details: { reason: "reason_required" } });

    expect(await resume()).toEqual({ streamId: stream.id, previousStatus: "halted_gap", cursorLedger: null });
    const [row] = await system.systemTx((tx) =>
      tx.select({ status: indexerStreams.status }).from(indexerStreams).where(eq(indexerStreams.id, stream.id)),
    );
    expect(row?.status).toBe("running");
    // Services may write audit entries but never read them; the test reads as the superuser.
    const admin = new pg.Client({ connectionString: database.urls.superuser });
    await admin.connect();
    const audit = await admin
      .query("select * from audit_logs where action = 'indexer.stream_resumed'")
      .finally(() => admin.end());
    expect(audit.rows).toHaveLength(1);
    expect(audit.rows[0]).toMatchObject({
      org_id: PLATFORM_ORGANIZATION_ID,
      environment: "testnet",
      actor_type: "user",
      actor_id: operator,
      actor_label: "ops@example.com",
      target_type: "indexer_stream",
      target_id: stream.id,
      metadata: { network: NETWORK, previousStatus: "halted_gap", reason: "RPC retention restored" },
    });

    await setStatus("paused");
    expect((await resume()).previousStatus).toBe("paused");
  });
});
