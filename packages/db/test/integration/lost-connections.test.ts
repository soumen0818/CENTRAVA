// What a transaction does when PostgreSQL drops its connection, as in a restart or a failover: the
// caller gets an error it can recognize, the process stays up, and the pool stays usable.
import { sql } from "drizzle-orm";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ConnectionLostError } from "../../src/pooled-database.js";
import { isTransient } from "../../src/processor/process-event.js";
import { createSystemDatabase, type SystemDatabase, type Tx } from "../../src/tenant.js";
import { startTestDatabase, type TestDatabase } from "../support/postgres.js";

let database: TestDatabase;
let system: SystemDatabase;
let admin: pg.Client;

beforeAll(async () => {
  database = await startTestDatabase();
  system = createSystemDatabase({ url: database.urls.system, applicationName: "test-lost", max: 2 });
  admin = new pg.Client({ connectionString: database.urls.superuser });
  await admin.connect();
});
afterAll(async () => {
  await system?.close();
  await admin?.end();
  await database?.stop();
});

const pid = async (tx: Tx) =>
  Number((await tx.execute<{ pid: number }>(sql`select pg_backend_pid() as pid`)).rows[0]?.pid);
const works = () => system.systemTx(async (tx) => (await pid(tx)) > 0);
/** Ends the connection and waits until the driver has seen it. */
const kill = async (id: number) => {
  await admin.query("select pg_terminate_backend($1)", [id]);
  await new Promise((resolve) => setTimeout(resolve, 50));
};

// Vitest fails the run on an uncaught exception, which is what the process would die of.
describe("a connection lost during a transaction", () => {
  it("between two queries: a recognizable error, and the next transaction works", async () => {
    for (let i = 0; i < 4; i++) {
      const lost = await system
        .systemTx(async (tx) => {
          await kill(await pid(tx));
          await pid(tx);
        })
        .catch((error: unknown) => error);
      expect(lost).toBeInstanceOf(ConnectionLostError);
      expect(isTransient(lost)).toBe(true);
    }
    expect(await works()).toBe(true);
  });

  it("during a query: the same", async () => {
    const lost = await system
      .systemTx(async (tx) => {
        const id = await pid(tx);
        await Promise.all([tx.execute(sql`select pg_sleep(10)`), kill(id)]);
      })
      .catch((error: unknown) => error);
    expect(isTransient(lost)).toBe(true);
    expect(await works()).toBe(true);
  });

  it("while the caller does something else and never queries again: COMMIT reports it", async () => {
    await expect(system.systemTx(async (tx) => kill(await pid(tx)))).rejects.toBeInstanceOf(ConnectionLostError);
    expect(await works()).toBe(true);
  });
});

describe("a transaction that cannot even begin", () => {
  it("gives its connection back: more of them than the pool has do not block it", async () => {
    for (let i = 0; i < 5; i++) {
      await expect(system.systemTx(works, { isolationLevel: "no such level" as "serializable" })).rejects.toThrow();
    }
    expect(await works()).toBe(true);
  });
});

describe("an ordinary error", () => {
  it("is passed on unchanged and keeps the connection", async () => {
    const before = await system.systemTx(pid);
    const mistake = new Error("a mistake in the caller");
    await expect(system.systemTx(() => Promise.reject(mistake))).rejects.toBe(mistake);
    const refused = await system.systemTx((tx) => tx.execute(sql`select 1 / 0`)).catch((error: unknown) => error);
    expect(refused).not.toBeInstanceOf(ConnectionLostError);
    expect(isTransient(refused)).toBe(false);
    expect(await system.systemTx(pid)).toBe(before);
  });
});
