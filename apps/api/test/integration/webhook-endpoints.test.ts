// Webhook endpoint management (P6-T01, webhooks.md, security-architecture.md §3) against a real
// PostgreSQL. The acceptance criteria: the secret is never retrievable after creation (not from any
// route, not from the API's database role, not in plaintext in the database or the audit log), and
// during a rotation overlap a delivery carries two signatures that each verify. Also: URL checks
// (the SSRF rules, with fixed DNS answers), changes and their audit entries, archiving, the
// per-environment limit, and test pings that reach the outbox but never the event log.
import { parsePublicId } from "@centrava/core";
import { createSecretBox, parseWebhookSecret, signWebhook, verifyWebhook } from "@centrava/core/webhooks";
import { runMigrations } from "@centrava/db";
import { closePool, startTestDatabase, type TestDatabase } from "@centrava/db/testing";
import { MAX_WEBHOOK_ENDPOINTS } from "@centrava/schemas";
import type { NestExpressApplication } from "@nestjs/platform-express";
import pg from "pg";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestApp } from "../../src/test-support/app.js";
import { testApiEnv } from "../../src/test-support/env.js";
import { APP_URL, Dashboard, Outbox, type TestUser } from "./support/dashboard.js";

const KEK = testApiEnv().WEBHOOK_SECRET_KEK;
const box = createSecretBox(KEK);

/** Fixed DNS answers: tests never touch real DNS. */
const DNS: Record<string, string[]> = {
  "hooks.example.com": ["93.184.215.14"],
  "other.example.com": ["93.184.215.15", "2606:2800:21f:cb07:6820:80da:af6b:8b2c"],
  "internal.example.com": ["10.0.0.7"],
  "rebind.example.com": ["93.184.215.14", "127.0.0.1"],
  "metadata.example.com": ["169.254.169.254"],
  "dev.example.com": ["192.168.1.20"],
};
const resolver = async (hostname: string) => {
  const addresses = DNS[hostname];
  if (addresses === undefined)
    throw Object.assign(new Error(`getaddrinfo ENOTFOUND ${hostname}`), { code: "ENOTFOUND" });
  return addresses.map((address) => ({ address, family: address.includes(":") ? (6 as const) : (4 as const) }));
};

interface Endpoint {
  id: string;
  object: string;
  environment: string;
  url: string;
  description: string | null;
  event_types: string[];
  status: string;
  previous_secret_expires_at: string | null;
  created_at: string;
  updated_at: string;
  secret?: string;
}

let database: TestDatabase;
let admin: pg.Pool;
let appRole: pg.Pool;
let app: NestExpressApplication;
let devApp: NestExpressApplication;
let dashboard: Dashboard;
let owner: TestUser;
let viewer: TestUser;
let developer: TestUser;
/** Owner of a second organization, so each half of the suite stays under the endpoint limit. */
let second: TestUser;
let orgId: string;

const api = () => request(app.getHttpServer());
const as = (user: TestUser, environment = "testnet") => Dashboard.headers(user, environment);

async function create(body: Record<string, unknown>, user = owner, environment = "testnet"): Promise<Endpoint> {
  const response = await api().post("/v1/webhook-endpoints").set(as(user, environment)).send(body);
  expect(response.status, JSON.stringify(response.body)).toBe(201);
  return response.body as Endpoint;
}

/** The UUID behind a `we_…` ID. */
const uuidOf = (publicId: string) => parsePublicId("we", publicId);

async function storedSecrets(publicId: string) {
  const id = uuidOf(publicId);
  const { rows } = await admin.query<{
    org_id: string;
    environment: string;
    secret_ciphertext: Buffer;
    previous_secret_ciphertext: Buffer | null;
    previous_secret_expires_at: Date | null;
  }>(
    "select org_id, environment, secret_ciphertext, previous_secret_ciphertext, previous_secret_expires_at from webhook_endpoints where id = $1",
    [id],
  );
  const row = rows[0];
  if (row === undefined) throw new Error(`no endpoint ${publicId}`);
  const context = { orgId: row.org_id, environment: row.environment, endpointId: id };
  return {
    ...row,
    current: box.open(row.secret_ciphertext, context),
    previous: row.previous_secret_ciphertext === null ? null : box.open(row.previous_secret_ciphertext, context),
  };
}

async function auditEntries(action: string, publicId: string) {
  const id = uuidOf(publicId);
  const { rows } = await admin.query<{ metadata: Record<string, unknown> }>(
    "select metadata from audit_logs where action = $1 and target_id = $2 order by created_at",
    [action, id],
  );
  return rows;
}

beforeAll(async () => {
  database = await startTestDatabase();
  await runMigrations(database.urls.owner);
  admin = new pg.Pool({ connectionString: database.urls.superuser, max: 2 });
  appRole = new pg.Pool({ connectionString: database.urls.app, max: 1 });
  const outbox = new Outbox();
  const env = {
    DATABASE_URL_APP: database.urls.app,
    DATABASE_URL_AUTH: database.urls.auth,
    APP_URL,
    FEATURE_MAINNET: "true",
  };
  app = await createTestApp({ env: testApiEnv(env), emailSender: outbox, webhookResolver: resolver });
  // The same database, with local development webhooks allowed (testnet only).
  devApp = await createTestApp({
    env: testApiEnv({ ...env, ALLOW_HTTP_WEBHOOKS: "true" }),
    emailSender: outbox,
    webhookResolver: resolver,
  });
  dashboard = new Dashboard(app, outbox, admin);
  owner = await dashboard.newUser();
  viewer = await dashboard.newUser();
  orgId = await dashboard.newOrganization(owner);
  await dashboard.join(viewer, orgId, "viewer");
  developer = await dashboard.newUser();
  await dashboard.join(developer, orgId, "developer");
  second = await dashboard.newUser();
  await dashboard.newOrganization(second);
  await admin.query("update organizations set mainnet_enabled = true where id = $1", [orgId]);
});

afterAll(async () => {
  await app?.close();
  await devApp?.close();
  await closePool(appRole);
  await closePool(admin);
  await database?.stop();
});

describe("creating an endpoint", () => {
  it("returns the endpoint and its secret, once", async () => {
    const endpoint = await create({
      url: "https://hooks.example.com/centrava",
      description: "Order service",
      event_types: ["deposit.credited", "exception.opened"],
    });
    expect(endpoint).toMatchObject({
      object: "webhook_endpoint",
      environment: "testnet",
      url: "https://hooks.example.com/centrava",
      description: "Order service",
      event_types: ["deposit.credited", "exception.opened"],
      status: "enabled",
      previous_secret_expires_at: null,
    });
    expect(endpoint.id).toMatch(/^we_[0-9a-z]{26}$/);
    expect(endpoint.secret).toMatch(/^whsec_/);
    expect(parseWebhookSecret(endpoint.secret ?? "")).toHaveLength(32);
  });

  it("defaults to every event type and no description, and stores the URL normalised", async () => {
    const endpoint = await create({ url: "https://Hooks.Example.com.:8443/a b?x=1" });
    expect(endpoint).toMatchObject({
      url: "https://hooks.example.com.:8443/a%20b?x=1",
      description: null,
      event_types: [],
    });
  });

  it("never shows or stores the secret readable again", async () => {
    const created = await create({ url: "https://hooks.example.com/secret-check" });
    const secret = created.secret ?? "";
    const key = Buffer.from(secret.slice("whsec_".length), "base64");

    // No route returns it.
    const got = await api().get(`/v1/webhook-endpoints/${created.id}`).set(as(owner));
    const listed = await api().get("/v1/webhook-endpoints?limit=100").set(as(owner));
    for (const response of [got, listed]) {
      expect(response.status).toBe(200);
      expect(response.text).not.toContain(secret.slice("whsec_".length));
      expect(response.text).not.toContain('"secret"');
    }

    // The database holds only the sealed form; the worker's key opens it.
    const stored = await storedSecrets(created.id);
    expect(stored.secret_ciphertext.includes(Buffer.from(secret))).toBe(false);
    expect(stored.secret_ciphertext.includes(key)).toBe(false);
    expect(stored.current).toBe(secret);

    // The API's database role cannot read the ciphertext at all.
    await expect(appRole.query("select secret_ciphertext from webhook_endpoints")).rejects.toMatchObject({
      code: "42501",
    });
    await expect(appRole.query("select previous_secret_ciphertext from webhook_endpoints")).rejects.toMatchObject({
      code: "42501",
    });

    // The audit entry names the URL and event types, never the secret.
    const [entry] = await auditEntries("webhook_endpoint.created", created.id);
    expect(entry?.metadata).toEqual({ url: "https://hooks.example.com/secret-check", event_types: [] });
    const { rows } = await admin.query<{ text: string }>("select metadata::text as text from audit_logs");
    for (const row of rows) expect(row.text).not.toContain(secret.slice("whsec_".length));
  });

  it("binds the sealed secret to its endpoint: copied to another row, it does not open", async () => {
    const a = await create({ url: "https://hooks.example.com/a" });
    const b = await create({ url: "https://hooks.example.com/b" });
    const stored = await storedSecrets(a.id);
    expect(() =>
      box.open(stored.secret_ciphertext, { orgId: stored.org_id, environment: "testnet", endpointId: uuidOf(b.id) }),
    ).toThrow();
  });

  it.each([
    ["http://hooks.example.com/x", "https://"],
    ["https://hooks.example.com:8080/x", "port 443"],
    ["https://user:pass@hooks.example.com/x", "user name or password"],
    ["https://localhost/x", "not localhost"],
    ["https://hooks/x", "single-label"],
    ["https://10.0.0.1/x", "not public"],
    ["https://[::1]/x", "not public"],
    ["https://2130706433/x", "not public"],
    ["https://internal.example.com/x", "not public"],
    ["https://rebind.example.com/x", "not public"],
    ["https://metadata.example.com/x", "not public"],
    ["https://unknown.example.com/x", "did not resolve"],
    ["not a url", "could not be read"],
  ])("refuses %s", async (url, reason) => {
    const response = await api().post("/v1/webhook-endpoints").set(as(owner)).send({ url });
    expect(response.status, JSON.stringify(response.body)).toBe(422);
    expect(response.body.code).toBe("webhook_url_not_allowed");
    expect(response.body.detail).toContain(reason);
  });

  it("refuses repeated or unknown event types", async () => {
    for (const event_types of [["deposit.credited", "deposit.credited"], ["webhook.ping"], ["deposit.observed"]]) {
      const response = await api()
        .post("/v1/webhook-endpoints")
        .set(as(owner))
        .send({ url: "https://hooks.example.com/x", event_types });
      expect(response.status, JSON.stringify(event_types)).toBe(400);
    }
  });

  it("does not store the response for an Idempotency-Key (it holds the secret)", async () => {
    const response = await api()
      .post("/v1/webhook-endpoints")
      .set(as(owner))
      .set("Idempotency-Key", "8e03978e-40d5-43e8-bc93-6894a57f9324")
      .send({ url: "https://hooks.example.com/idempotent" });
    expect(response.status).toBeLessThan(500);
    const { rows } = await admin.query("select 1 from idempotency_keys where key = $1", [
      "8e03978e-40d5-43e8-bc93-6894a57f9324",
    ]);
    expect(rows).toHaveLength(0);
  });

  it("allows http, other ports and private addresses only on testnet with ALLOW_HTTP_WEBHOOKS", async () => {
    const local = await request(devApp.getHttpServer())
      .post("/v1/webhook-endpoints")
      .set(as(owner))
      .send({ url: "http://127.0.0.1:3001/hooks" });
    expect(local.status, JSON.stringify(local.body)).toBe(201);
    expect(local.body.url).toBe("http://127.0.0.1:3001/hooks");
    const named = await request(devApp.getHttpServer())
      .post("/v1/webhook-endpoints")
      .set(as(owner))
      .send({ url: "http://dev.example.com:4000/hooks" });
    expect(named.status).toBe(201);

    // Mainnet keeps the full rules, the setting notwithstanding.
    const mainnet = await request(devApp.getHttpServer())
      .post("/v1/webhook-endpoints")
      .set(as(owner, "mainnet"))
      .send({ url: "http://127.0.0.1:3001/hooks" });
    expect(mainnet.status).toBe(422);
    expect(mainnet.body.code).toBe("webhook_url_not_allowed");
  });

  it("is for developers, admins and owners: viewers can neither create nor read", async () => {
    const refused = await api()
      .post("/v1/webhook-endpoints")
      .set(as(viewer))
      .send({ url: "https://hooks.example.com/v" });
    expect(refused.status).toBe(403);
    expect((await api().get("/v1/webhook-endpoints").set(as(viewer))).status).toBe(403);
    await create({ url: "https://hooks.example.com/developer" }, developer);
  });

  it("works with an API key that holds webhooks:write", async () => {
    const key = await api()
      .post("/v1/api-keys")
      .set(as(owner))
      .send({ name: "Webhook manager", permissions: ["webhooks:read", "webhooks:write"] });
    expect(key.status).toBe(201);
    const response = await api()
      .post("/v1/webhook-endpoints")
      .set("Authorization", `Bearer ${key.body.secret}`)
      .send({ url: "https://other.example.com/hooks" });
    expect(response.status, JSON.stringify(response.body)).toBe(201);
  });
});

describe("listing and reading", () => {
  it("keeps environments apart", async () => {
    const mainnet = await create({ url: "https://hooks.example.com/mainnet" }, owner, "mainnet");
    expect(mainnet.environment).toBe("mainnet");
    const testnetList = await api().get("/v1/webhook-endpoints?limit=100").set(as(owner));
    expect(testnetList.body.data.map((e: Endpoint) => e.id)).not.toContain(mainnet.id);
    expect((await api().get(`/v1/webhook-endpoints/${mainnet.id}`).set(as(owner))).status).toBe(404);
    expect((await api().get(`/v1/webhook-endpoints/${mainnet.id}`).set(as(owner, "mainnet"))).status).toBe(200);
  });

  it("pages newest first", async () => {
    const first = await api().get("/v1/webhook-endpoints?limit=2").set(as(owner));
    expect(first.body.has_more).toBe(true);
    const second = await api()
      .get(`/v1/webhook-endpoints?limit=2&starting_after=${first.body.next_cursor}`)
      .set(as(owner));
    const ids = [...first.body.data, ...second.body.data].map((e: Endpoint) => e.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids).toEqual([...ids].sort().reverse());
  });
});

describe("updating", () => {
  it("changes the URL, description, event types and status, and audits what changed", async () => {
    const endpoint = await create({ url: "https://hooks.example.com/before", description: "Before" });
    const response = await api()
      .patch(`/v1/webhook-endpoints/${endpoint.id}`)
      .set(as(owner))
      .send({
        url: "https://other.example.com/after",
        description: "",
        event_types: ["outflow.detected"],
        status: "disabled",
      });
    expect(response.status, JSON.stringify(response.body)).toBe(200);
    expect(response.body).toMatchObject({
      url: "https://other.example.com/after",
      description: null,
      event_types: ["outflow.detected"],
      status: "disabled",
    });
    const [entry] = await auditEntries("webhook_endpoint.updated", endpoint.id);
    expect(entry?.metadata).toEqual({
      changes: {
        url: { from: "https://hooks.example.com/before", to: "https://other.example.com/after" },
        description: { from: "Before", to: null },
        event_types: { from: [], to: ["outflow.detected"] },
        status: { from: "enabled", to: "disabled" },
      },
    });
    // The secret is untouched by an update.
    expect((await storedSecrets(endpoint.id)).current).toBe(endpoint.secret);
  });

  it("changes nothing, and audits nothing, when nothing differs", async () => {
    const endpoint = await create({ url: "https://hooks.example.com/same", event_types: ["deposit.credited"] });
    const response = await api()
      .patch(`/v1/webhook-endpoints/${endpoint.id}`)
      .set(as(owner))
      .send({ url: "https://hooks.example.com/same", event_types: ["deposit.credited"], status: "enabled" });
    expect(response.status).toBe(200);
    expect(await auditEntries("webhook_endpoint.updated", endpoint.id)).toHaveLength(0);
  });

  it("re-enables an auto-disabled endpoint", async () => {
    const endpoint = await create({ url: "https://hooks.example.com/auto" });
    await admin.query("update webhook_endpoints set status = 'auto_disabled' where id = $1", [uuidOf(endpoint.id)]);
    const response = await api()
      .patch(`/v1/webhook-endpoints/${endpoint.id}`)
      .set(as(owner))
      .send({ status: "enabled" });
    expect(response.body.status).toBe("enabled");
  });

  it("checks a new URL like at creation", async () => {
    const endpoint = await create({ url: "https://hooks.example.com/check" });
    const response = await api()
      .patch(`/v1/webhook-endpoints/${endpoint.id}`)
      .set(as(owner))
      .send({ url: "https://internal.example.com/x" });
    expect(response.status).toBe(422);
    expect(response.body.code).toBe("webhook_url_not_allowed");
  });

  it("refuses an empty change and archiving through PATCH", async () => {
    const endpoint = await create({ url: "https://hooks.example.com/empty" });
    for (const body of [{}, { status: "archived" }, { status: "auto_disabled" }]) {
      const response = await api().patch(`/v1/webhook-endpoints/${endpoint.id}`).set(as(owner)).send(body);
      expect(response.status, JSON.stringify(body)).toBe(400);
    }
  });
});

describe("deleting", () => {
  it("archives the endpoint, once; it stays listed and can no longer change", async () => {
    const endpoint = await create({ url: "https://hooks.example.com/delete" }, second);
    await api().post(`/v1/webhook-endpoints/${endpoint.id}/rotate-secret`).set(as(second)).send({}).expect(200);

    const deleted = await api().delete(`/v1/webhook-endpoints/${endpoint.id}`).set(as(second));
    expect(deleted.status).toBe(200);
    expect(deleted.body).toMatchObject({ id: endpoint.id, status: "archived", previous_secret_expires_at: null });
    const again = await api().delete(`/v1/webhook-endpoints/${endpoint.id}`).set(as(second));
    expect(again.status).toBe(200);
    expect(again.body.status).toBe("archived");
    expect(await auditEntries("webhook_endpoint.deleted", endpoint.id)).toHaveLength(1);

    // The rotated-out secret is dropped at once.
    expect((await storedSecrets(endpoint.id)).previous).toBeNull();

    const listed = await api().get("/v1/webhook-endpoints?limit=100").set(as(second));
    expect(listed.body.data.find((e: Endpoint) => e.id === endpoint.id)?.status).toBe("archived");

    for (const call of [
      api().patch(`/v1/webhook-endpoints/${endpoint.id}`).set(as(second)).send({ status: "enabled" }),
      api().post(`/v1/webhook-endpoints/${endpoint.id}/rotate-secret`).set(as(second)).send({}),
      api().post(`/v1/webhook-endpoints/${endpoint.id}/test`).set(as(second)),
    ]) {
      const response = await call;
      expect(response.status).toBe(409);
      expect(response.body.code).toBe("webhook_endpoint_archived");
    }
  });
});

describe("rotating the secret", () => {
  it("keeps the previous secret signing during the overlap: deliveries carry two signatures", async () => {
    const endpoint = await create({ url: "https://hooks.example.com/rotate" }, second);
    const before = Date.now();
    const rotated = await api().post(`/v1/webhook-endpoints/${endpoint.id}/rotate-secret`).set(as(second)).send({});
    expect(rotated.status, JSON.stringify(rotated.body)).toBe(200);
    const newSecret = rotated.body.secret as string;
    expect(newSecret).toMatch(/^whsec_/);
    expect(newSecret).not.toBe(endpoint.secret);
    const expires = Date.parse(rotated.body.previous_secret_expires_at);
    expect(expires - before).toBeGreaterThanOrEqual(24 * 3_600_000 - 1_000);
    expect(expires - before).toBeLessThanOrEqual(24 * 3_600_000 + 60_000);

    // What the worker will find: the new secret first, the old one until the overlap ends.
    const stored = await storedSecrets(endpoint.id);
    expect(stored.current).toBe(newSecret);
    expect(stored.previous).toBe(endpoint.secret);

    const message = { id: "evt_01jfz6c3kq8w0p6m3m9g7r2x4b", timestamp: Math.floor(Date.now() / 1000), body: "{}" };
    const signature = signWebhook({ ...message, secrets: [stored.current, stored.previous ?? ""] });
    expect(signature.split(" ")).toHaveLength(2);
    const headers = {
      "webhook-id": message.id,
      "webhook-timestamp": String(message.timestamp),
      "webhook-signature": signature,
    };
    // A receiver that still has the old secret, and one that already has the new one, both verify.
    for (const secret of [newSecret, endpoint.secret ?? ""]) {
      expect(verifyWebhook({ body: message.body, headers, secrets: [secret] }).id).toBe(message.id);
    }

    const [entry] = await auditEntries("webhook_endpoint.secret_rotated", endpoint.id);
    expect(entry?.metadata).toEqual({
      overlap_hours: 24,
      previous_secret_expires_at: rotated.body.previous_secret_expires_at,
    });
    expect(JSON.stringify(entry)).not.toContain(newSecret.slice("whsec_".length));
  });

  it("with overlap_hours 0, retires the previous secret at once", async () => {
    const endpoint = await create({ url: "https://hooks.example.com/leaked" }, second);
    const rotated = await api()
      .post(`/v1/webhook-endpoints/${endpoint.id}/rotate-secret`)
      .set(as(second))
      .send({ overlap_hours: 0 });
    expect(rotated.status).toBe(200);
    expect(rotated.body.previous_secret_expires_at).toBeNull();
    const stored = await storedSecrets(endpoint.id);
    expect(stored.current).toBe(rotated.body.secret);
    expect(stored.previous).toBeNull();
    expect(stored.previous_secret_expires_at).toBeNull();
  });

  it("rotating again inside an overlap drops the oldest secret: never more than two", async () => {
    const endpoint = await create({ url: "https://hooks.example.com/twice" }, second);
    const first = await api()
      .post(`/v1/webhook-endpoints/${endpoint.id}/rotate-secret`)
      .set(as(second))
      .send({ overlap_hours: 2 });
    const again = await api().post(`/v1/webhook-endpoints/${endpoint.id}/rotate-secret`).set(as(second)).send({});
    const stored = await storedSecrets(endpoint.id);
    expect(stored.current).toBe(again.body.secret);
    expect(stored.previous).toBe(first.body.secret);
    expect([stored.current, stored.previous]).not.toContain(endpoint.secret);
  });

  it("accepts no body, and refuses overlaps outside 0–24 hours", async () => {
    const endpoint = await create({ url: "https://hooks.example.com/bounds" }, second);
    expect((await api().post(`/v1/webhook-endpoints/${endpoint.id}/rotate-secret`).set(as(second))).status).toBe(200);
    for (const overlap_hours of [-1, 25, 1.5]) {
      const response = await api()
        .post(`/v1/webhook-endpoints/${endpoint.id}/rotate-secret`)
        .set(as(second))
        .send({ overlap_hours });
      expect(response.status, String(overlap_hours)).toBe(400);
    }
  });

  it("is only possible through the locked-down function, for the caller's own endpoints", async () => {
    const endpoint = await create({ url: "https://hooks.example.com/direct" }, second);
    const { rows } = await admin.query<{ org_id: string }>("select org_id from webhook_endpoints where id = $1", [
      uuidOf(endpoint.id),
    ]);
    const client = await appRole.connect();
    try {
      // Copying the secret column needs SELECT on it, which centrava_app does not have.
      await client.query("begin");
      await client.query("select set_config('app.org_id', $1, true), set_config('app.environment', 'testnet', true)", [
        rows[0]?.org_id,
      ]);
      await expect(
        client.query("update webhook_endpoints set previous_secret_ciphertext = secret_ciphertext where id = $1", [
          uuidOf(endpoint.id),
        ]),
      ).rejects.toMatchObject({ code: "42501" });
      await client.query("rollback");
      // The function refuses without a tenant context.
      await expect(
        client.query("select public.rotate_webhook_endpoint_secret($1, '\\x00'::bytea, null)", [uuidOf(endpoint.id)]),
      ).rejects.toMatchObject({ code: "42501" });
      // And with another organization's context it finds nothing to rotate.
      await client.query("begin");
      await client.query("select set_config('app.org_id', $1, true), set_config('app.environment', 'testnet', true)", [
        orgId,
      ]);
      const other = await client.query<{ rotated: boolean | null }>(
        "select public.rotate_webhook_endpoint_secret($1, '\\x00'::bytea, null) as rotated",
        [uuidOf(endpoint.id)],
      );
      expect(other.rows[0]?.rotated).toBeNull();
      await client.query("rollback");
    } finally {
      client.release();
    }
    expect((await storedSecrets(endpoint.id)).current).toBe(endpoint.secret);
  });
});

describe("test pings", () => {
  it("queues a webhook.ping for this endpoint only, outside the event log", async () => {
    const endpoint = await create({ url: "https://hooks.example.com/ping", event_types: ["deposit.credited"] }, second);
    const response = await api().post(`/v1/webhook-endpoints/${endpoint.id}/test`).set(as(second));
    expect(response.status, JSON.stringify(response.body)).toBe(202);
    expect(response.body).toMatchObject({
      object: "event",
      type: "webhook.ping",
      environment: "testnet",
      data: { object: { id: endpoint.id, object: "webhook_endpoint", url: "https://hooks.example.com/ping" } },
    });
    expect(response.body.id).toMatch(/^evt_/);
    expect(response.body.data.object).not.toHaveProperty("secret");
    expect(response.text).not.toContain((endpoint.secret ?? "").slice("whsec_".length));

    const { rows } = await admin.query<{ endpoint_id: string; type: string; payload: { object: { id: string } } }>(
      "select endpoint_id, type, payload from outbox_events where type = 'webhook.ping' and endpoint_id = $1",
      [uuidOf(endpoint.id)],
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]?.payload.object.id).toBe(endpoint.id);

    const log = await api().get("/v1/events?limit=100").set(as(second));
    expect(log.status).toBe(200);
    expect(log.body.data.map((event: { id: string }) => event.id)).not.toContain(response.body.id);
    expect((await api().get(`/v1/events/${response.body.id}`).set(as(second))).status).toBe(404);
  });

  it("refuses a disabled endpoint", async () => {
    const endpoint = await create({ url: "https://hooks.example.com/paused" }, second);
    await api().patch(`/v1/webhook-endpoints/${endpoint.id}`).set(as(second)).send({ status: "disabled" }).expect(200);
    const response = await api().post(`/v1/webhook-endpoints/${endpoint.id}/test`).set(as(second));
    expect(response.status).toBe(409);
    expect(response.body.code).toBe("webhook_endpoint_disabled");
  });

  it("the database keeps targeted events and real events apart", async () => {
    await expect(
      admin.query(
        "insert into outbox_events (id, org_id, environment, type, event_key, api_version, payload) values (gen_random_uuid(), $1, 'testnet', 'webhook.ping', 'webhook.ping:untargeted', '2026-12-15', '{}')",
        [orgId],
      ),
    ).rejects.toMatchObject({ constraint: "outbox_events_endpoint_check" });
  });
});

describe("the per-environment limit", () => {
  it(`allows ${MAX_WEBHOOK_ENDPOINTS} endpoints that are not archived`, async () => {
    const limited = await dashboard.newUser();
    await dashboard.newOrganization(limited);
    const made: Endpoint[] = [];
    // Concurrent creations cannot slip past the limit.
    const results = await Promise.all(
      Array.from({ length: MAX_WEBHOOK_ENDPOINTS + 2 }, (_, index) =>
        api()
          .post("/v1/webhook-endpoints")
          .set(as(limited))
          .send({ url: `https://hooks.example.com/limit/${index}` }),
      ),
    );
    for (const result of results) if (result.status === 201) made.push(result.body);
    expect(made).toHaveLength(MAX_WEBHOOK_ENDPOINTS);
    const refused = results.filter((result) => result.status === 409);
    expect(refused).toHaveLength(2);
    expect(refused[0]?.body.code).toBe("webhook_endpoint_limit_reached");

    // Archived endpoints do not count.
    await api().delete(`/v1/webhook-endpoints/${made[0]?.id}`).set(as(limited)).expect(200);
    await api()
      .post("/v1/webhook-endpoints")
      .set(as(limited))
      .send({ url: "https://hooks.example.com/limit/again" })
      .expect(201);
  });
});
