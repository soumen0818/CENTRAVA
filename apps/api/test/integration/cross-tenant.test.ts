// The cross-tenant suite (P5-T13), generated from the route table: every route in `ROUTES` is called
// with another tenant's IDs, and no answer may reveal that tenant's data.
//
// Two organizations, A and B, each get one object of every kind (destination, customer, deposit
// address, credited and unmatched deposits, an outflow, journal entries, an exception, events, an
// API key, a webhook endpoint with its URL and secret, a member and an invitation), through the
// real API and the production processor. Then every route runs in three passes against A's objects:
//
// 1. B's owner (dashboard session) in testnet;
// 2. B's API key (every permission a key may hold) in testnet;
// 3. A's own owner in **mainnet**: environment-scoped objects of testnet must be invisible there.
//
// Path parameters are filled with A's IDs (matched by the parameter's own schema), and so is every
// query parameter that accepts one of A's IDs (filters and cursors). Each response must not contain
// any of A's IDs (public or raw), names, emails, addresses or transaction hashes, except values the
// request itself sent. A route that names an object in its path answers 404. Finally A's objects,
// read by A, must be exactly as before: no other tenant's call changed anything.
//
// A new route without a case here fails the coverage test, so the suite grows with the API.
import { randomBytes } from "node:crypto";
import { newUuid, parsePublicId, toPublicId, type Uuid } from "@centrava/core";
import {
  assignDestinations,
  type ClaimedRun,
  claimReconciliationRun,
  completeReconciliationRun,
  createSystemDatabase,
  type DecodeOutcome,
  type EventDecoder,
  ensureLiveStream,
  fanOutPendingEvents,
  loadReconciliationTargets,
  processPendingEvents,
  runMigrations,
  type SystemDatabase,
  schema,
  type TokenMovement,
} from "@centrava/db";
import { closePool, startTestDatabase, type TestDatabase } from "@centrava/db/testing";
import { API_KEY_PERMISSIONS, ROUTES, type RouteContract, routeIdempotency, routePermission } from "@centrava/schemas";
import type { NestExpressApplication } from "@nestjs/platform-express";
import pg from "pg";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestApp } from "../../src/test-support/app.js";
import { FakeChainReader } from "../../src/test-support/chain.js";
import { testApiEnv } from "../../src/test-support/env.js";
import { APP_URL, Dashboard, Outbox, type TestUser } from "./support/dashboard.js";
import { randomAccountAddress, randomContractAddress } from "./support/strkey.js";

const NETWORK = "stellar:local" as const;
const KEY = { network: NETWORK, networkEpoch: 1 };
const XLM = "019414c0-0000-7000-8000-0000000fc001";
const XLM_ID = toPublicId("ast", XLM as Uuid);
const XLM_CONTRACT = randomContractAddress();

let database: TestDatabase;
let admin: pg.Pool;
let system: SystemDatabase;
let app: NestExpressApplication;
let chain: FakeChainReader;
let dashboard: Dashboard;
let streamId: string;
let ledger = 9_000;

const api = () => request(app.getHttpServer());

// ---------------------------------------------------------------------------------------------
// Fixtures: one object of every kind per organization.

const outcomes = new Map<string, DecodeOutcome>();
const decoder: EventDecoder = {
  version: 1,
  decode: (raw) => outcomes.get(raw.eventId) ?? { status: "skip", reason: "other_event" },
};

async function storeEvent(movement: Partial<TokenMovement>): Promise<string> {
  ledger += 1;
  const txHash = randomBytes(32).toString("hex");
  const row = {
    id: newUuid(),
    network: NETWORK,
    streamId,
    eventId: `${String(ledger * 4096).padStart(19, "0")}-0000000000`,
    ledger,
    ledgerClosedAt: new Date("2026-12-24T10:00:00.000Z"),
    txHash,
    operationIndex: 0,
    eventIndex: 0,
    contractId: XLM_CONTRACT,
    eventType: "contract" as const,
    topicsXdr: ["AAAADwAAAAh0cmFuc2Zlcg=="],
    valueXdr: "AAAACgAAAAAAAAAAAAAAAAAAAAE=",
  };
  await system.systemTx((tx) => tx.insert(schema.chainEvents).values(row));
  outcomes.set(row.eventId, {
    status: "ok",
    event: {
      decoderVersion: 1,
      kind: "transfer",
      from: randomAccountAddress(),
      to: null,
      amount: 10_000_000n,
      routing: { kind: "none" },
      ...movement,
      eventId: row.eventId,
      ledger: row.ledger,
      txHash,
      operationIndex: 0,
      contractId: row.contractId,
    },
  });
  return txHash;
}

interface World {
  owner: TestUser;
  orgId: string;
  /** Public IDs of the organization's objects, by prefix (environment-scoped and organization-wide). */
  ids: Record<string, string>;
  /** Other identifying values: names, emails, addresses, transaction hashes. */
  values: string[];
  apiKey: string;
}

/** Organization-wide objects: the same in testnet and mainnet (members belong to the organization). */
const ORGANIZATION_WIDE_PREFIXES = new Set(["org", "usr", "mem", "inv"]);

async function buildWorld(label: string): Promise<World> {
  const owner = await dashboard.newUser();
  const orgId = await dashboard.newOrganization(owner);
  const as = Dashboard.headers(owner);
  const send = <T extends request.Test>(test: T) => test.set(as);
  const name = `Org ${label} ${newUuid()}`;
  expect((await send(api().patch("/v1/organization")).send({ name })).status).toBe(200);

  const viewer = await dashboard.newUser();
  await dashboard.join(viewer, orgId, "viewer");
  // Back to the owner's own organization (join made the viewer's session active there, not the owner's).

  const vaultAddress = randomContractAddress();
  chain.deployVault(vaultAddress);
  const destination = await send(api().post("/v1/destinations")).send({
    address: vaultAddress,
    label: `Vault ${label}`,
  });
  expect(destination.status).toBe(201);
  expect((await send(api().put(`/v1/destinations/${destination.body.id}/assets/${XLM_ID}`))).status).toBe(200);

  const externalRef = `user-${label}-${newUuid()}`;
  const customer = await send(api().post("/v1/customers")).send({
    external_ref: externalRef,
    display_name: `Customer ${label}`,
  });
  expect(customer.status).toBe(201);
  const address = await send(api().post("/v1/deposit-addresses"))
    .set("Idempotency-Key", `"${newUuid()}"`)
    .send({ customer: customer.body.id, destination: destination.body.id });
  expect(address.status).toBe(201);

  const creditedTx = await storeEvent({
    to: vaultAddress,
    amount: 1_250_000_000n,
    routing: { kind: "u64", value: BigInt(address.body.routing_id) },
  });
  const unmatchedTx = await storeEvent({ to: vaultAddress, amount: 5n, routing: { kind: "u64", value: 3n } });
  const outflowTx = await storeEvent({ from: vaultAddress, to: randomAccountAddress(), amount: 30n });
  await processPendingEvents(system, KEY, decoder, { maxEvents: 1_000 });

  const key = await send(api().post("/v1/api-keys")).send({
    name: `Key ${label}`,
    permissions: [...API_KEY_PERMISSIONS],
  });
  expect(key.status).toBe(201);
  const webhookUrl = `https://hooks.example.com/${label.toLowerCase()}-${newUuid()}`;
  const webhook = await send(api().post("/v1/webhook-endpoints")).send({ url: webhookUrl });
  expect(webhook.status).toBe(201);
  // A delivery to retry: the test ping, fanned out as the worker would, then failed.
  expect((await send(api().post(`/v1/webhook-endpoints/${webhook.body.id}/test`))).status).toBe(202);
  await fanOutPendingEvents(system);
  await admin.query(
    "update webhook_deliveries set status = 'failed', attempt_count = 1, next_attempt_at = null where endpoint_id = $1",
    [parsePublicId("we", webhook.body.id)],
  );
  // A finished reconciliation with a discrepancy, so its results name the vault and an exception.
  const run = await send(api().post("/v1/reconciliation-runs")).send({ destinations: [destination.body.id] });
  expect(run.status).toBe(201);
  await assignDestinations(system, NETWORK, 1);
  await admin.query("update stream_watches set status = 'watching'");
  await admin.query("update indexer_streams set cursor = $1, cursor_ledger = $2 where id = $3", [
    `${((BigInt(ledger) << 32n) | 0xffff_ffffn).toString().padStart(19, "0")}-4294967295`,
    ledger,
    streamId,
  ]);
  const claimed = (await claimReconciliationRun(system, NETWORK, 60_000)) as ClaimedRun;
  const targets = await loadReconciliationTargets(system, claimed, NETWORK);
  const readings = targets.map((target) => ({ ...target, balance: 1n, ledger }));
  expect(await completeReconciliationRun(system, claimed, NETWORK, readings)).toMatchObject({ result: "discrepancy" });
  const inviteeEmail = `invitee-${label.toLowerCase()}-${newUuid()}@example.test`;
  const invitation = await send(api().post("/v1/invitations")).send({ email: inviteeEmail, role: "developer" });
  expect(invitation.status).toBe(201);

  const first = async (path: string, predicate: (item: Record<string, unknown>) => boolean = () => true) => {
    const response = await send(api().get(path));
    expect(response.status, path).toBe(200);
    const item = (response.body.data as Record<string, unknown>[]).find(predicate);
    expect(item, path).toBeDefined();
    return item as Record<string, unknown> & { id: string };
  };
  const viewerMember = await first("/v1/members?role=viewer");
  const ownerMember = await first("/v1/members?role=owner");
  const deposit = await first("/v1/deposits?status=credited");
  const unmatched = await first("/v1/deposits?status=unmatched");
  const outflow = await first("/v1/outflows");
  const entry = await first("/v1/ledger/entries");
  const exception = await first("/v1/exceptions");
  const event = await first("/v1/events");
  const delivery = await first("/v1/webhook-deliveries");

  return {
    owner,
    orgId,
    apiKey: key.body.secret,
    ids: {
      org: toPublicId("org", orgId as Uuid),
      usr: ownerMember["user"] as string,
      usr_viewer: viewerMember["user"] as string,
      mem: viewerMember.id,
      mem_owner: ownerMember.id,
      inv: invitation.body.id,
      dst: destination.body.id,
      cus: customer.body.id,
      addr: address.body.id,
      dep: deposit.id,
      dep_unmatched: unmatched.id,
      out: outflow.id,
      je: entry.id,
      exc: exception.id,
      evt: event.id,
      key: key.body.id,
      we: webhook.body.id,
      wd: delivery.id,
      rec: run.body.id,
    },
    values: [
      name,
      externalRef,
      `Customer ${label}`,
      `Vault ${label}`,
      `Key ${label}`,
      vaultAddress,
      owner.email,
      viewer.email,
      inviteeEmail,
      creditedTx,
      unmatchedTx,
      outflowTx,
      webhookUrl,
      webhook.body.secret,
    ],
  };
}

// ---------------------------------------------------------------------------------------------
// Cases: what each route needs beyond the generated parts.

type Pass = "other_tenant" | "other_tenant_key" | "mainnet";

interface RouteCase {
  /** A valid body (so a refusal is about the tenant, not about the input), given A's world. */
  body?: (a: World) => object;
  /** Extra query strings to try, given A's world (identifying values that are not IDs). */
  queries?: (a: World) => string[];
  /** A query string every call needs (a required parameter that names nothing of A's). */
  requiredQuery?: string;
  /** Status B's owner must get (pass 1) when the route names none of A's objects in its path. */
  expectOtherTenant?: { status: number; code?: string };
}

const CASES: Record<string, RouteCase> = {
  getAuthContext: {},
  getOrganization: {},
  updateOrganization: { body: () => ({ name: "Renamed by its own owner" }), expectOtherTenant: { status: 200 } },
  listAssets: {},
  listMembers: {},
  getMember: {},
  updateMember: { body: () => ({ role: "admin" }) },
  removeMember: {},
  // Inviting A's member must work for B: "already a member" would reveal A's membership.
  createInvitation: {
    body: (a) => ({ email: a.values[7] ?? "", role: "viewer" }),
    expectOtherTenant: { status: 201 },
  },
  listInvitations: {},
  cancelInvitation: {},
  // An address belongs to one organization; the refusal does not say which.
  createDestination: {
    body: (a) => ({ address: a.values[5] ?? "", label: "Mine" }),
    expectOtherTenant: { status: 409, code: "destination_already_registered" },
  },
  listDestinations: {},
  getDestination: {},
  updateDestination: { body: () => ({ label: "Hijacked" }) },
  allowDestinationAsset: {},
  disallowDestinationAsset: {},
  // external_ref is unique per tenant: B may use A's, and learns nothing.
  createCustomer: {
    body: (a) => ({ external_ref: a.values[1] ?? "" }),
    expectOtherTenant: { status: 201 },
  },
  listCustomers: { queries: (a) => [`external_ref=${encodeURIComponent(a.values[1] ?? "")}`] },
  getCustomer: {},
  updateCustomer: { body: () => ({ display_name: "Hijacked" }) },
  listCustomerBalances: {},
  createDepositAddress: {
    body: (a) => ({ customer: a.ids["cus"], destination: a.ids["dst"] }),
    expectOtherTenant: { status: 404, code: "resource_not_found" },
  },
  listDepositAddresses: {},
  getDepositAddress: {},
  disableDepositAddress: {},
  sendTestDeposit: {},
  listDeposits: {
    queries: (a) => [`transaction_hash=${a.values[9]}`, "expand[]=customer&expand[]=journal_entry&expand[]=evidence"],
  },
  getDeposit: {},
  listDepositTotals: { requiredQuery: "created[gte]=2020-01-01T00:00:00Z" },
  listOutflows: { queries: (a) => [`transaction_hash=${a.values[11]}`, "expand[]=journal_entry&expand[]=evidence"] },
  getOutflow: {},
  listBalances: {},
  listJournalEntries: {},
  getJournalEntry: {},
  createReconciliationRun: {
    body: (a) => ({ destinations: [a.ids["dst"]] }),
    expectOtherTenant: { status: 404, code: "resource_not_found" },
  },
  listReconciliationRuns: {},
  getReconciliationRun: {},
  listExceptions: { queries: () => ["expand[]=trail"] },
  getException: {},
  updateException: { body: () => ({ status: "dismissed", note: "Not mine to close." }) },
  listEvents: {},
  getEvent: {},
  // Any organization may send webhooks to any URL: B using A's URL learns nothing.
  createWebhookEndpoint: { body: (a) => ({ url: a.values[12] ?? "" }), expectOtherTenant: { status: 201 } },
  listWebhookEndpoints: {},
  getWebhookEndpoint: {},
  updateWebhookEndpoint: { body: () => ({ description: "Hijacked" }) },
  deleteWebhookEndpoint: {},
  rotateWebhookEndpointSecret: { body: () => ({ overlap_hours: 0 }) },
  testWebhookEndpoint: {},
  listWebhookDeliveries: {},
  getWebhookDelivery: {},
  retryWebhookDelivery: {},
  retryWebhookEndpointDeliveries: { body: () => ({ created: { gte: "2020-01-01T00:00:00Z" } }) },
  getIndexerStatus: {},
  createApiKey: { body: () => ({ name: "Mine", permissions: ["org:read"] }), expectOtherTenant: { status: 201 } },
  listApiKeys: {},
  revokeApiKey: {},
  // Owners and admins only; B's full-access key is refused (no API key can hold audit:read).
  listAuditLogs: {},
};

/** Routes without authentication: nothing tenant-specific to test. */
const PUBLIC_ROUTES = new Set(["getHealth", "getReadiness"]);

/** Organization-wide routes: in the mainnet pass, A sees its own members and settings by design. */
const ORGANIZATION_WIDE_ROUTES = new Set([
  "getAuthContext",
  "getOrganization",
  "updateOrganization",
  "listMembers",
  "getMember",
  "updateMember",
  "removeMember",
  "createInvitation",
  "listInvitations",
  "cancelInvitation",
  // Organization-wide entries (members, settings) show in both environments by design.
  "listAuditLogs",
]);

// ---------------------------------------------------------------------------------------------
// Generation.

function idsAccepted(schema: { safeParse(value: unknown): { success: boolean } }, world: World): string[] {
  return Object.values(world.ids).filter((id) => schema.safeParse(id).success);
}

/** The route's path with every parameter filled with one of A's IDs; undefined if it has none. */
function pathFor(route: RouteContract, a: World): string | undefined {
  const params = route.request?.params;
  if (params === undefined) return undefined;
  let path: string = route.path;
  for (const [name, schema] of Object.entries(params.shape)) {
    const candidates = name === "asset" ? [XLM_ID] : idsAccepted(schema as never, a);
    expect(candidates, `${route.operationId}: no fixture ID fits {${name}}`).not.toHaveLength(0);
    path = path.replace(`{${name}}`, candidates[0] as string);
  }
  return path;
}

/** Query strings that put A's IDs into every query parameter accepting one. */
function queriesFor(route: RouteContract, a: World): string[] {
  const query = route.request?.query;
  const generated: string[] = [];
  if (query !== undefined) {
    for (const [name, schema] of Object.entries(query.shape)) {
      if (name === "limit") continue;
      for (const id of idsAccepted(schema as never, a)) generated.push(`${name}=${id}`);
    }
  }
  const { queries, requiredQuery = "" } = CASES[route.operationId] ?? {};
  return ["", ...generated, ...(queries?.(a) ?? [])].map((q) => [requiredQuery, q].filter(Boolean).join("&"));
}

/** What must never appear in another tenant's answer. */
function secretsOf(a: World, pass: Pass): string[] {
  const ids = Object.entries(a.ids)
    .filter(([prefix]) => pass !== "mainnet" || !ORGANIZATION_WIDE_PREFIXES.has(prefix.split("_")[0] ?? ""))
    .map(([, id]) => id);
  const raw = ids.map((id) => parsePublicId(id.slice(0, id.indexOf("_")) as never, id) as string);
  // In mainnet, A's own name and people are visible (organization-wide); its testnet data is not.
  const values =
    pass === "mainnet" ? a.values.filter((_, index) => index >= 9 || index === 1 || index === 5) : a.values;
  return [...ids, ...raw, ...values];
}

async function sendWithRetry(build: () => request.Test): Promise<request.Response> {
  for (let attempt = 0; ; attempt += 1) {
    const response = await build();
    if (response.status !== 429 || attempt >= 10) return response;
    const wait = Number(response.headers["retry-after"] ?? "1");
    await new Promise((resolve) => setTimeout(resolve, Math.max(1, wait) * 1000));
  }
}

interface Call {
  route: RouteContract;
  url: string;
  body: object | undefined;
  response: request.Response;
}

async function callRoute(route: RouteContract, url: string, body: object | undefined, headers: Record<string, string>) {
  const response = await sendWithRetry(() => {
    const method = route.method as "get" | "post" | "put" | "patch" | "delete";
    let test = api()[method](url).set(headers);
    if (routeIdempotency(route) !== "unsupported") test = test.set("Idempotency-Key", `"${newUuid()}"`);
    return body === undefined ? test : test.send(body);
  });
  return { route, url, body, response } satisfies Call;
}

/**
 * Fails if the answer contains one of A's secrets. `sent` is everything the caller has sent so far
 * in this pass: B inviting A's member's address and then listing its own invitations sees that
 * address again, which reveals nothing.
 */
function assertNoLeak(call: Call, secrets: string[], sent: string) {
  const text = JSON.stringify(call.response.body ?? {}) + (call.response.text ?? "");
  for (const secret of secrets) {
    if (sent.includes(secret)) continue; // the caller's own input
    expect(text.includes(secret), `${call.route.method.toUpperCase()} ${call.url} revealed ${secret}`).toBe(false);
  }
}

/** Runs every route for one pass and checks each answer. Returns the operation IDs called. */
async function runPass(pass: Pass, a: World, headers: Record<string, string>, keyPermissions?: ReadonlySet<string>) {
  const called = new Set<string>();
  const secrets = secretsOf(a, pass);
  let sent = "";
  for (const route of ROUTES) {
    if (PUBLIC_ROUTES.has(route.operationId)) continue;
    const routeCase = CASES[route.operationId] ?? {};
    const mutates = route.method !== "get";
    // Mainnet pass: A acting in its own mainnet. Organization-wide changes would be real changes.
    if (pass === "mainnet" && mutates && ORGANIZATION_WIDE_ROUTES.has(route.operationId)) {
      called.add(route.operationId);
      continue;
    }
    const permission = routePermission(route);
    const denied = keyPermissions !== undefined && permission !== undefined && !keyPermissions.has(permission);
    const path = pathFor(route, a);
    const body = routeCase.body?.(a);
    const urls =
      path !== undefined ? [path] : queriesFor(route, a).map((q) => (q === "" ? route.path : `${route.path}?${q}`));

    for (const url of urls) {
      sent += ` ${url} ${JSON.stringify(body ?? {})}`;
      const call = await callRoute(route, url, body, headers);
      called.add(route.operationId);
      const label = `${pass}: ${route.method.toUpperCase()} ${url} → ${call.response.status} ${call.response.body?.code ?? ""}`;
      expect(call.response.status, label).toBeLessThan(500);
      assertNoLeak(call, secrets, sent);

      if (denied) {
        expect(call.response.body.code, label).toBe("permission_denied");
      } else if (path !== undefined && !(pass === "mainnet" && ORGANIZATION_WIDE_ROUTES.has(route.operationId))) {
        // Naming another tenant's (or environment's) object: it does not exist for this caller.
        if (pass === "mainnet") {
          expect(["resource_not_found", "environment_disabled"], label).toContain(call.response.body.code);
        } else {
          expect(call.response.status, label).toBe(404);
          expect(call.response.body.code, label).toBe("resource_not_found");
        }
      } else if (pass === "other_tenant" && routeCase.expectOtherTenant !== undefined && url === urls[0]) {
        expect(call.response.status, label).toBe(routeCase.expectOtherTenant.status);
        if (routeCase.expectOtherTenant.code !== undefined) {
          expect(call.response.body.code, label).toBe(routeCase.expectOtherTenant.code);
        }
      } else if (!mutates && !(pass === "mainnet" && call.response.body?.code === "environment_disabled")) {
        expect(call.response.status, label).toBe(200);
      }
    }
  }
  return called;
}

/** Everything A can read about itself in testnet, to prove nothing changed. */
async function snapshot(a: World) {
  const as = Dashboard.headers(a.owner);
  const paths = [
    "/v1/organization",
    "/v1/members?limit=100",
    "/v1/invitations?limit=100",
    "/v1/api-keys?limit=100",
    "/v1/destinations?limit=100",
    `/v1/destinations/${a.ids["dst"]}`,
    "/v1/customers?limit=100",
    `/v1/customers/${a.ids["cus"]}/balances`,
    "/v1/deposit-addresses?limit=100",
    "/v1/deposits?limit=100",
    "/v1/deposit-totals?created[gte]=2020-01-01T00:00:00Z",
    "/v1/outflows?limit=100",
    "/v1/balances",
    "/v1/ledger/entries?limit=100",
    "/v1/reconciliation-runs?limit=100",
    `/v1/reconciliation-runs/${a.ids["rec"]}`,
    "/v1/exceptions?limit=100&expand[]=trail",
    "/v1/events?limit=100",
    "/v1/webhook-endpoints?limit=100",
    `/v1/webhook-endpoints/${a.ids["we"]}`,
    "/v1/webhook-deliveries?limit=100",
    `/v1/webhook-deliveries/${a.ids["wd"]}`,
  ];
  const result: Record<string, unknown> = {};
  for (const path of paths) {
    const response = await sendWithRetry(() => api().get(path).set(as));
    expect(response.status, path).toBe(200);
    result[path] = response.body;
  }
  return result;
}

// ---------------------------------------------------------------------------------------------

let a: World;
let b: World;

beforeAll(async () => {
  database = await startTestDatabase();
  await runMigrations(database.urls.owner);
  admin = new pg.Pool({ connectionString: database.urls.superuser, max: 2 });
  system = createSystemDatabase({ url: database.urls.system, applicationName: "test-processor", max: 4 });
  chain = new FakeChainReader(NETWORK);
  const outbox = new Outbox();
  app = await createTestApp({
    env: testApiEnv({
      DATABASE_URL_APP: database.urls.app,
      DATABASE_URL_AUTH: database.urls.auth,
      APP_URL,
      // The mainnet pass needs mainnet reachable at all; organizations still need their own switch.
      FEATURE_MAINNET: "true",
    }),
    emailSender: outbox,
    chainReader: chain,
    webhookResolver: async () => [{ address: "93.184.215.14", family: 4 }],
  });
  dashboard = new Dashboard(app, outbox, admin);
  await admin.query(
    `insert into assets (id, network, contract_id, kind, code, issuer, decimals, display_symbol, display_name, verified)
     values ($1, $2, $3, 'sac_native', 'XLM', null, 7, 'XLM', 'Stellar Lumens', true)`,
    [XLM, NETWORK, XLM_CONTRACT],
  );
  streamId = (await system.systemTx((tx) => ensureLiveStream(tx, { ...KEY, destinationGroup: 0 }))).id;
  a = await buildWorld("A");
  b = await buildWorld("B");
  await admin.query("update organizations set mainnet_enabled = true where id = $1", [a.orgId]);
}, 300_000);

afterAll(async () => {
  await app?.close();
  await system?.close();
  await closePool(admin);
  await database?.stop();
});

describe("the cross-tenant suite", () => {
  it("has a case for every route, and every route was called in every pass", async () => {
    const protectedRoutes = ROUTES.filter((route) => !PUBLIC_ROUTES.has(route.operationId)).map((r) => r.operationId);
    expect(Object.keys(CASES).sort()).toEqual([...protectedRoutes].sort());
    for (const route of ROUTES) {
      if (PUBLIC_ROUTES.has(route.operationId)) expect(routePermission(route)).toBeUndefined();
      if (route.request?.body !== undefined) expect(CASES[route.operationId]?.body, route.operationId).toBeDefined();
    }
  });

  it("never shows or changes another organization's data, nor testnet data in mainnet", async () => {
    const before = await snapshot(a);
    // Both worlds hold the same kinds of objects, so B's lists are never trivially empty.
    expect(Object.keys(b.ids).sort()).toEqual(Object.keys(a.ids).sort());

    const passes: [Pass, Record<string, string>, ReadonlySet<string>?][] = [
      ["other_tenant", Dashboard.headers(b.owner)],
      ["other_tenant_key", { Authorization: `Bearer ${b.apiKey}` }, API_KEY_PERMISSIONS],
      ["mainnet", Dashboard.headers(a.owner, "mainnet")],
    ];
    const protectedRoutes = ROUTES.filter((route) => !PUBLIC_ROUTES.has(route.operationId)).map((r) => r.operationId);
    for (const [pass, headers, keyPermissions] of passes) {
      const called = await runPass(pass, a, headers, keyPermissions);
      expect([...called].sort(), pass).toEqual([...protectedRoutes].sort());
    }

    expect(await snapshot(a)).toEqual(before);
  }, 300_000);
});
