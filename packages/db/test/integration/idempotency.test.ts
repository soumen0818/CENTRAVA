// Idempotency keys (P5-T05): the shared request transaction and the key queries, as centrava_app.
import { createHash } from "node:crypto";
import { isDomainError } from "@centrava/core";
import { sql } from "drizzle-orm";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  claimIdempotencyKey,
  completeIdempotencyKey,
  type IdempotentRequest,
  lockIdempotencyKey,
} from "../../src/idempotency.js";
import { runMigrations } from "../../src/migrate.js";
import { type AppDatabase, createAppDatabase, type TenantPrincipal, type Tx } from "../../src/tenant.js";
import { closePool } from "../../src/testing/pools.js";
import { DENIED, expectPgError } from "../support/errors.js";
import { startTestDatabase, type TestDatabase } from "../support/postgres.js";
import { insertOrganization } from "../support/tenants.js";

const A: TenantPrincipal = { orgId: "0193f2a0-0000-7000-8000-0000000000a1", environment: "testnet" };
const A_MAINNET: TenantPrincipal = { ...A, environment: "mainnet" };
const B: TenantPrincipal = { orgId: "0193f2a0-0000-7000-8000-0000000000b1", environment: "testnet" };

let database: TestDatabase;
let app: AppDatabase;
let admin: pg.Pool;

const fingerprint = (text: string) => new Uint8Array(createHash("sha256").update(text).digest());
const request = (key: string, body = "{}"): IdempotentRequest => ({
  key,
  fingerprint: fingerprint(body),
  method: "POST",
  path: "/v1/things",
});

/** Rows of the probe table, read as the superuser (outside any tenant context). */
async function probeNotes(): Promise<string[]> {
  const { rows } = await admin.query<{ note: string }>("select note from shared_tx_probe order by note");
  return rows.map((row) => row.note);
}

const note = (tx: Tx, principal: TenantPrincipal, text: string) =>
  tx.execute(
    sql`insert into shared_tx_probe (org_id, environment, note) values (${principal.orgId}, ${principal.environment}, ${text})`,
  );

async function expectInvariant(promise: Promise<unknown>, message: RegExp): Promise<void> {
  const error = await promise.then(
    () => undefined,
    (caught: unknown) => caught,
  );
  expect(isDomainError(error) && error.code === "invariant_violation", String(error)).toBe(true);
  expect(String((error as Error).message)).toMatch(message);
}

beforeAll(async () => {
  database = await startTestDatabase();
  await runMigrations(database.urls.owner);
  admin = new pg.Pool({ connectionString: database.urls.superuser, max: 2 });
  await admin.query(`
    create table shared_tx_probe (
      org_id uuid not null,
      environment environment not null,
      note text not null
    );
    alter table shared_tx_probe enable row level security;
    alter table shared_tx_probe force row level security;
    create policy tenant_isolation on shared_tx_probe
      using (org_id = app_current_org_id() and environment = app_current_environment())
      with check (org_id = app_current_org_id() and environment = app_current_environment());
    grant select, insert on shared_tx_probe to centrava_app;
  `);
  await insertOrganization(database, A.orgId, "org-a");
  await insertOrganization(database, B.orgId, "org-b");
  app = createAppDatabase({ url: database.urls.app, applicationName: "test-api", max: 4 });
});

afterAll(async () => {
  await app?.close();
  await closePool(admin);
  await database?.stop();
});

describe("sharedTenantTx", () => {
  it("makes tenantTx calls inside join one transaction: all commit together", async () => {
    await app.sharedTenantTx(A, async () => {
      await app.tenantTx(A, (tx) => note(tx, A, "join-1"));
      await app.tenantTx(A, (tx) => note(tx, A, "join-2"));
      expect(await probeNotes()).not.toContain("join-1"); // not committed yet
    });
    expect(await probeNotes()).toEqual(expect.arrayContaining(["join-1", "join-2"]));
  });

  it("rolls back everything, joined calls included, when the callback fails", async () => {
    await expect(
      app.sharedTenantTx(A, async () => {
        await app.tenantTx(A, (tx) => note(tx, A, "rolled-back"));
        throw new Error("handler failed");
      }),
    ).rejects.toThrow("handler failed");
    expect(await probeNotes()).not.toContain("rolled-back");
  });

  it("runs a joined call as a savepoint: its own failure undoes only its work", async () => {
    await app.sharedTenantTx(A, async (tx) => {
      await note(tx, A, "outer-kept");
      await expect(
        app.tenantTx(A, async (inner) => {
          await note(inner, A, "inner-undone");
          throw new Error("inner failed");
        }),
      ).rejects.toThrow("inner failed");
    });
    const notes = await probeNotes();
    expect(notes).toContain("outer-kept");
    expect(notes).not.toContain("inner-undone");
  });

  it("refuses another tenant, overlapping calls, options and nesting", async () => {
    await app.sharedTenantTx(A, async () => {
      await expectInvariant(
        app.tenantTx(B, async () => undefined),
        /another tenant/,
      );
      await expectInvariant(
        app.tenantTx(A_MAINNET, async () => undefined),
        /another tenant/,
      );
      await expectInvariant(
        app.tenantTx(A, async () => undefined, { isolationLevel: "serializable" }),
        /transaction options/,
      );
      await expectInvariant(
        app.sharedTenantTx(A, async () => undefined),
        /inside a shared transaction/,
      );
      const results = await Promise.allSettled([
        app.tenantTx(A, (tx) => tx.execute(sql`select pg_sleep(0.05)`)),
        app.tenantTx(A, async () => undefined),
      ]);
      expect(results.map((result) => result.status)).toEqual(["fulfilled", "rejected"]);
    });
  });

  it("gives work still running after the callback its own transaction", async () => {
    let late: Promise<unknown> = Promise.resolve();
    await app.sharedTenantTx(A, async () => {
      late = (async () => {
        await new Promise((resolve) => setTimeout(resolve, 50));
        await app.tenantTx(A, (tx) => note(tx, A, "fire-and-forget"));
      })();
    });
    await late;
    expect(await probeNotes()).toContain("fire-and-forget");
  });

  it("runs afterCommit callbacks once the shared transaction has committed, in order", async () => {
    const seen: string[][] = [];
    await app.sharedTenantTx(A, async () => {
      await app.tenantTx(A, (tx) => note(tx, A, "after-commit-1"));
      await app.afterCommit(async () => {
        seen.push(await probeNotes()); // another connection: sees only committed rows
        await app.tenantTx(A, (tx) => note(tx, A, "after-commit-2")); // its own transaction
      });
      await app.afterCommit(async () => {
        seen.push(await probeNotes());
      });
      expect(seen).toEqual([]);
    });
    expect(seen[0]).toContain("after-commit-1");
    expect(seen[1]).toContain("after-commit-2");
  });

  it("drops afterCommit callbacks when the shared transaction rolls back", async () => {
    let ran = false;
    await expect(
      app.sharedTenantTx(A, async () => {
        await app.afterCommit(async () => {
          ran = true;
        });
        throw new Error("handler failed");
      }),
    ).rejects.toThrow("handler failed");
    expect(ran).toBe(false);
  });

  it("runs every afterCommit callback even if one throws, then rethrows the first error", async () => {
    let second = false;
    await expect(
      app.sharedTenantTx(A, async () => {
        await app.afterCommit(async () => {
          throw new Error("first failed");
        });
        await app.afterCommit(async () => {
          second = true;
        });
      }),
    ).rejects.toThrow("first failed");
    expect(second).toBe(true);
  });

  it("runs afterCommit at once outside a shared transaction", async () => {
    let ran = false;
    await app.afterCommit(async () => {
      ran = true;
    });
    expect(ran).toBe(true);
  });
});

describe("idempotency keys", () => {
  it("claims a new key once; later the stored response is found with its fingerprint", async () => {
    const first = await app.sharedTenantTx(A, async (tx) => {
      expect(await lockIdempotencyKey(tx, A, "k-1")).toBe(true);
      const claim = await claimIdempotencyKey(tx, A, request("k-1"));
      await completeIdempotencyKey(tx, "k-1", 201, { id: "thing_1" });
      return claim;
    });
    expect(first).toEqual({ state: "claimed" });

    const again = await app.sharedTenantTx(A, async (tx) => {
      expect(await lockIdempotencyKey(tx, A, "k-1")).toBe(true);
      return claimIdempotencyKey(tx, A, request("k-1", '{"other":true}'));
    });
    expect(again).toEqual({
      state: "seen",
      fingerprint: fingerprint("{}"),
      completed: true,
      responseStatus: 201,
      responseBody: { id: "thing_1" },
    });
  });

  it("stores a 204 (no body) as JSON null", async () => {
    await app.sharedTenantTx(A, async (tx) => {
      await claimIdempotencyKey(tx, A, request("k-204"));
      await completeIdempotencyKey(tx, "k-204", 204, undefined);
    });
    const { rows } = await admin.query(
      "select response_status, response_body from idempotency_keys where key = 'k-204'",
    );
    expect(rows[0]).toEqual({ response_status: 204, response_body: null });
    const { rows: typed } = await admin.query(
      "select jsonb_typeof(response_body) as type from idempotency_keys where key = 'k-204'",
    );
    expect(typed[0].type).toBe("null");
  });

  it("leaves no key behind when the request's transaction rolls back", async () => {
    await expect(
      app.sharedTenantTx(A, async (tx) => {
        await claimIdempotencyKey(tx, A, request("k-crash"));
        throw new Error("crashed mid-request");
      }),
    ).rejects.toThrow("crashed mid-request");
    const { rowCount } = await admin.query("select 1 from idempotency_keys where key = 'k-crash'");
    expect(rowCount).toBe(0);
  });

  it("lets only one transaction hold a key's lock; other keys and tenants are independent", async () => {
    let release: () => void = () => undefined;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    let locked: () => void = () => undefined;
    const isLocked = new Promise<void>((resolve) => {
      locked = resolve;
    });
    const holder = app.sharedTenantTx(A, async (tx) => {
      expect(await lockIdempotencyKey(tx, A, "k-lock")).toBe(true);
      locked();
      await held;
    });
    await isLocked;
    expect(await app.tenantTx(A, (tx) => lockIdempotencyKey(tx, A, "k-lock"))).toBe(false);
    expect(await app.tenantTx(A, (tx) => lockIdempotencyKey(tx, A, "k-other"))).toBe(true);
    expect(await app.tenantTx(B, (tx) => lockIdempotencyKey(tx, B, "k-lock"))).toBe(true);
    expect(await app.tenantTx(A_MAINNET, (tx) => lockIdempotencyKey(tx, A_MAINNET, "k-lock"))).toBe(true);
    release();
    await holder;
    // Transaction-level: released at commit.
    expect(await app.tenantTx(A, (tx) => lockIdempotencyKey(tx, A, "k-lock"))).toBe(true);
  });

  it("scopes keys to the organization and environment", async () => {
    await app.sharedTenantTx(A, async (tx) => {
      await claimIdempotencyKey(tx, A, request("k-scope"));
      await completeIdempotencyKey(tx, "k-scope", 200, { ok: "a" });
    });
    for (const other of [B, A_MAINNET]) {
      const claim = await app.sharedTenantTx(other, async (tx) => {
        const result = await claimIdempotencyKey(tx, other, request("k-scope", "different"));
        await completeIdempotencyKey(tx, "k-scope", 200, { ok: "other" });
        return result;
      });
      expect(claim).toEqual({ state: "claimed" });
    }
  });

  it("reuses an expired key for a new request (before the worker deletes it)", async () => {
    await app.sharedTenantTx(A, async (tx) => {
      await claimIdempotencyKey(tx, A, request("k-old"));
      await completeIdempotencyKey(tx, "k-old", 201, { id: "old" });
    });
    await admin.query(
      "update idempotency_keys set created_at = now() - interval '25 hours', expires_at = now() - interval '1 hour' where key = 'k-old'",
    );
    const claim = await app.sharedTenantTx(A, async (tx) => {
      const result = await claimIdempotencyKey(tx, A, request("k-old", "new body"));
      await completeIdempotencyKey(tx, "k-old", 201, { id: "new" });
      return result;
    });
    expect(claim).toEqual({ state: "claimed" });
    const { rows } = await admin.query(
      "select response_body, expires_at - created_at = interval '24 hours' as fresh from idempotency_keys where key = 'k-old' and org_id = $1",
      [A.orgId],
    );
    expect(rows[0]).toEqual({ response_body: { id: "new" }, fresh: true });
  });

  it("cannot rewrite a live key's request, or delete keys, outside the claim statement", async () => {
    // The new column grants allow the expired-key upsert; a live key is still protected by its
    // WHERE clause, and centrava_app still has no DELETE.
    await expectPgError(
      app.tenantTx(A, (tx) => tx.execute(sql`delete from idempotency_keys where key = 'k-1'`)),
      DENIED,
      /permission denied/,
    );
    await expect(
      app.tenantTx(A, (tx) => tx.execute(sql`update idempotency_keys set org_id = ${B.orgId} where key = 'k-1'`)),
    ).rejects.toThrow();
  });
});
