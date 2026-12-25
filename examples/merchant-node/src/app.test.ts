// The shop without Centrava: the API is a small fake behind the real SDK, and webhooks are signed by an
// independent library. apps/web/e2e/merchant-example.spec.ts runs it against the real system.
import { mkdtemp, rm } from "node:fs/promises";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Centrava } from "@centrava/sdk";
import { Webhook } from "standardwebhooks";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createApp } from "./app.ts";
import { Store } from "./store.ts";

const SECRET = `whsec_${Buffer.alloc(32, 7).toString("base64")}`;
const ADDRESS = `W${"A".repeat(68)}`;

let folder: string;
let store: Store;
let server: Server;
let shop: string;
/** What the fake API was asked, as "METHOD /path". */
let asked: string[];
let customerExists: boolean;
let apiDown: boolean;

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

const fakeApi: typeof fetch = async (input, init) => {
  const request = new Request(input, init);
  const { pathname } = new URL(request.url);
  asked.push(`${request.method} ${pathname}`);
  if (apiDown) return json(503, {});
  if (pathname === "/v1/customers" && request.method === "POST") {
    if (customerExists) return json(409, { code: "external_ref_taken", detail: "Taken.", status: 409 });
    return json(201, { object: "customer", id: "cus_1" });
  }
  if (pathname === "/v1/customers")
    return json(200, { object: "list", data: [{ object: "customer", id: "cus_1" }], has_more: false });
  if (pathname === "/v1/deposit-addresses") return json(201, { object: "deposit_address", address: ADDRESS });
  if (pathname === "/v1/customers/cus_1/balances") {
    return json(200, { object: "list", data: [{ amount_formatted: "900719925474.0993", asset: { symbol: "XLM" } }] });
  }
  return json(404, {});
};

async function open(): Promise<void> {
  store = new Store(join(folder, "shop.db"));
  const centrava = new Centrava({
    apiKey: "ck_test_example",
    baseUrl: "http://localhost:4000",
    fetch: fakeApi,
    maxRetries: 0,
  });
  const app = createApp({ centrava, destination: "dst_1", webhookSecrets: [SECRET], store });
  server = await new Promise<Server>((done) => {
    const listening = app.listen(0, "127.0.0.1", () => done(listening));
  });
  shop = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

async function close(): Promise<void> {
  server.closeAllConnections();
  await new Promise((done) => server.close(done));
  store.close();
}

beforeEach(async () => {
  for (const method of ["log", "warn", "error"] as const) vi.spyOn(console, method).mockImplementation(() => {});
  asked = [];
  customerExists = false;
  apiDown = false;
  folder = await mkdtemp(join(tmpdir(), "example-shop-"));
  await open();
});

afterEach(async () => {
  vi.restoreAllMocks();
  await close();
  await rm(folder, { recursive: true, force: true });
});

const post = (path: string, headers: Record<string, string> = {}, body = "") =>
  fetch(`${shop}${path}`, { method: "POST", redirect: "manual", headers, body });

async function addUser(name: string): Promise<string> {
  const form = new URLSearchParams({ name });
  const response = await fetch(`${shop}/users`, { method: "POST", redirect: "manual", body: form });
  expect(response.status).toBe(303);
  return response.headers.get("location") as string;
}

const pageOf = async (path: string) => (await fetch(`${shop}${path}`)).text();

function credited(id: string, deposit = "dep_1"): string {
  return JSON.stringify({
    id,
    type: "deposit.credited",
    created_at: "2026-12-25T10:00:00.000Z",
    data: { object: { id: deposit, customer: "cus_1", amount_formatted: "2.5", asset: { symbol: "XLM" } } },
  });
}

function deliver(body: string, { secret = SECRET, at = new Date(), sent = body } = {}): Promise<Response> {
  const { id } = JSON.parse(body) as { id: string };
  return post(
    "/webhooks/centrava",
    {
      "content-type": "application/json",
      "webhook-id": id,
      "webhook-timestamp": String(Math.floor(at.getTime() / 1000)),
      "webhook-signature": new Webhook(secret).sign(id, at, body),
    },
    sent,
  );
}

it("gives a user an address and shows the ledger's exact balance", async () => {
  const user = await addUser("Asha");
  expect(await pageOf(user)).toContain("Get a deposit address");
  expect((await post(`${user}/address`)).status).toBe(303);
  const page = await pageOf(user);
  expect(page).toContain(ADDRESS);
  expect(page).toContain("900719925474.0993 XLM");
});

it("continues when an earlier try created the customer but stopped before the address", async () => {
  customerExists = true;
  const user = await addUser("Asha");
  await post(`${user}/address`);
  expect(asked).toEqual(["POST /v1/customers", "GET /v1/customers", "POST /v1/deposit-addresses"]);
  expect(await pageOf(user)).toContain(ADDRESS);
});

it("handles an event once, however often it arrives, also after a restart", async () => {
  expect((await deliver(credited("evt_1"))).status).toBe(204);
  expect((await deliver(credited("evt_1"))).status).toBe(204);
  await close();
  await open();
  expect((await deliver(credited("evt_1"))).status).toBe(204);
  expect(store.payments("cus_1")).toHaveLength(1);
  expect(await pageOf("/")).toContain("3 times, handled once");
});

it("refuses a webhook that is forged, changed, old or empty", async () => {
  const other = `whsec_${Buffer.alloc(32, 8).toString("base64")}`;
  const answers = await Promise.all([
    deliver(credited("evt_1"), { secret: other }),
    deliver(credited("evt_2"), { sent: credited("evt_2").replace("2.5", "2500") }),
    deliver(credited("evt_3"), { at: new Date(Date.now() - 10 * 60_000) }),
    post("/webhooks/centrava"),
  ]);
  expect(answers.map(({ status }) => status)).toEqual([400, 400, 400, 400]);
  expect(store.events()).toEqual([]);
  expect(store.payments("cus_1")).toEqual([]);
});

it("saves nothing and asks for the event again when its work fails", async () => {
  const broken = JSON.stringify({ id: "evt_1", type: "deposit.credited", data: { object: { customer: "cus_1" } } });
  expect((await deliver(broken)).status).toBe(500);
  expect(store.events()).toEqual([]);
  expect((await deliver(credited("evt_1"))).status).toBe(204);
  expect(store.payments("cus_1")).toHaveLength(1);
});

it("accepts event types it does not know", async () => {
  expect((await deliver(JSON.stringify({ id: "evt_1", type: "something.new", data: {} }))).status).toBe(204);
});

it("shows a user's name as text, never as markup", async () => {
  const page = await pageOf(await addUser('<img src=x onerror="alert(1)">'));
  expect(page).not.toContain("<img");
  expect(page).toContain("&lt;img src=x onerror=&quot;alert(1)&quot;&gt;");
});

it("refuses forms sent from another website", async () => {
  const user = await addUser("Asha");
  expect((await post(`${user}/address`, { "sec-fetch-site": "cross-site" })).status).toBe(403);
  expect(asked).toEqual([]);
});

it("says so when Centrava does not answer, and works again afterwards", async () => {
  const user = await addUser("Asha");
  apiDown = true;
  const response = await post(`${user}/address`);
  expect(response.status).toBe(502);
  expect(await response.text()).toContain("Centrava could not do this. Try again.");
  apiDown = false;
  expect((await post(`${user}/address`)).status).toBe(303);
});
