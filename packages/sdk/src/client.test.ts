import { readFileSync } from "node:fs";
import { inspect } from "node:util";
import { afterEach, describe, expect, it, vi } from "vitest";
import { BASE_URL, fakeApi, json, KEY } from "../test/fake-api.js";
import { Centrava, type CentravaOptions, VERSION } from "./index.js";

const read = (path: string) => JSON.parse(readFileSync(new URL(path, import.meta.url), "utf8"));
const make = (options: Partial<CentravaOptions>) => () =>
  new Centrava({ apiKey: KEY, baseUrl: "http://localhost:4000", ...options });

afterEach(() => vi.unstubAllGlobals());

describe("options", () => {
  it("explains a missing or damaged API key without repeating it", () => {
    expect(make({ apiKey: undefined as unknown as string })).toThrow("apiKey is missing");
    for (const apiKey of ["whsec_secretvalue", `${KEY}\n`, ` ${KEY}`]) {
      expect(make({ apiKey })).toThrow(/ck_test_/);
      expect(make({ apiKey })).not.toThrow(new RegExp(apiKey.trim()));
    }
  });

  it("never sends the key unencrypted to another machine, unless told to", () => {
    expect(make({ baseUrl: "http://api.example.com" })).toThrow(/unencrypted/);
    expect(make({ baseUrl: "http://localhost.evil.example" })).toThrow(/unencrypted/);
    expect(make({ baseUrl: "http://api:4000", allowInsecureHttp: true })).not.toThrow();
    for (const baseUrl of ["http://localhost:4000", "http://127.0.0.1:4000/", "http://[::1]:4000"]) {
      expect(make({ baseUrl })).not.toThrow();
    }
  });

  it.each(["", "localhost:4000", "ftp://x", "https://u:p@x.example", "https://x.example?a=1", "https://x.example/v1/"])(
    "refuses the base URL %j",
    (baseUrl) => {
      expect(make({ baseUrl })).toThrow(TypeError);
    },
  );

  it("refuses limits that would switch the protection off", () => {
    for (const timeoutMs of [0, -1, Number.NaN, 2 ** 31]) expect(make({ timeoutMs })).toThrow(/timeoutMs/);
    for (const maxRetries of [-1, 1.5, Number.NaN]) expect(make({ maxRetries })).toThrow(/maxRetries/);
  });

  it("refuses to run in a browser", () => {
    vi.stubGlobal("window", {});
    vi.stubGlobal("document", {});
    expect(make({})).toThrow(/every visitor could read the API key/);
    expect(make({ dangerouslyAllowBrowser: true })).not.toThrow();
  });
});

describe("requests", () => {
  it("send the key only as a bearer token, below any base path", async () => {
    const { centrava, requests } = fakeApi([json({ object: "auth_context" })], { baseUrl: `${BASE_URL}/centrava/` });
    await centrava.account.whoami();
    expect(requests[0]?.url).toBe(`${BASE_URL}/centrava/v1/whoami`);
    expect(requests[0]?.headers.get("authorization")).toBe(`Bearer ${KEY}`);
    expect(requests[0]?.headers.get("cookie")).toBeNull();
    expect(requests[0]?.headers.get("user-agent")).toBe(`centrava-sdk-js/${VERSION}`);
    expect(requests[0]?.redirect).toBe("manual");
  });

  it("the key does not show up when the client is logged", () => {
    const { centrava } = fakeApi([]);
    expect(inspect(centrava, { depth: 10, showHidden: true })).not.toContain(KEY);
    expect(JSON.stringify(centrava)).not.toContain(KEY);
  });

  it("the version is the package's", () => {
    expect(VERSION).toBe(read("../package.json").version);
  });
});

// The API's contract decides what the SDK must offer: whatever an API key may do.
describe("coverage of the API", () => {
  interface Operation {
    operationId: string;
    "x-centrava-permission"?: string;
    requestBody?: { content: { "application/json": { schema: { properties: Record<string, unknown> } } } };
  }
  const paths = read("../../schemas/openapi.json").paths as Record<string, Record<string, Operation>>;
  const permissions = paths["/v1/api-keys"]?.["post"]?.requestBody?.content["application/json"].schema.properties[
    "permissions"
  ] as { items: { enum: string[] } };
  const forKeys = Object.entries(paths).flatMap(([path, methods]) =>
    Object.entries(methods)
      .filter(([, { "x-centrava-permission": needs }]) => needs && permissions.items.enum.includes(needs))
      .map(([method, { operationId }]) => ({ operationId, request: `${method.toUpperCase()} ${path}` })),
  );

  const period = { created: { gte: "2026-12-01T00:00:00Z" } };
  const CALLS: Record<string, (c: Centrava) => PromiseLike<unknown>> = {
    getAuthContext: (c) => c.account.whoami(),
    getOrganization: (c) => c.account.organization(),
    getIndexerStatus: (c) => c.account.indexerStatus(),
    listAssets: (c) => c.assets.list(),
    createDestination: (c) => c.destinations.create({ address: "C", label: "Vault" }),
    listDestinations: (c) => c.destinations.list(),
    getDestination: (c) => c.destinations.get("ID"),
    updateDestination: (c) => c.destinations.update("ID", { label: "New" }),
    allowDestinationAsset: (c) => c.destinations.allowAsset("ID", "ASSET"),
    disallowDestinationAsset: (c) => c.destinations.disallowAsset("ID", "ASSET"),
    createCustomer: (c) => c.customers.create({ external_ref: "u" }),
    listCustomers: (c) => c.customers.list(),
    getCustomer: (c) => c.customers.get("ID"),
    updateCustomer: (c) => c.customers.update("ID", { status: "archived" }),
    listCustomerBalances: (c) => c.customers.balances("ID"),
    createDepositAddress: (c) => c.depositAddresses.create({ customer: "c", destination: "d" }),
    listDepositAddresses: (c) => c.depositAddresses.list(),
    getDepositAddress: (c) => c.depositAddresses.get("ID"),
    disableDepositAddress: (c) => c.depositAddresses.disable("ID"),
    sendTestDeposit: (c) => c.depositAddresses.sendTest("ID"),
    listDeposits: (c) => c.deposits.list(),
    getDeposit: (c) => c.deposits.get("ID"),
    listDepositTotals: (c) => c.deposits.totals(period),
    listOutflows: (c) => c.outflows.list(),
    getOutflow: (c) => c.outflows.get("ID"),
    listBalances: (c) => c.ledger.balances(),
    listJournalEntries: (c) => c.ledger.listEntries(),
    getJournalEntry: (c) => c.ledger.getEntry("ID"),
    createReconciliationRun: (c) => c.reconciliationRuns.create({}),
    listReconciliationRuns: (c) => c.reconciliationRuns.list(),
    getReconciliationRun: (c) => c.reconciliationRuns.get("ID"),
    listExceptions: (c) => c.exceptions.list(),
    getException: (c) => c.exceptions.get("ID"),
    listEvents: (c) => c.events.list(),
    getEvent: (c) => c.events.get("ID"),
    createWebhookEndpoint: (c) => c.webhookEndpoints.create({ url: "https://x.example" }),
    listWebhookEndpoints: (c) => c.webhookEndpoints.list(),
    getWebhookEndpoint: (c) => c.webhookEndpoints.get("ID"),
    updateWebhookEndpoint: (c) => c.webhookEndpoints.update("ID", { status: "disabled" }),
    deleteWebhookEndpoint: (c) => c.webhookEndpoints.delete("ID"),
    rotateWebhookEndpointSecret: (c) => c.webhookEndpoints.rotateSecret("ID"),
    testWebhookEndpoint: (c) => c.webhookEndpoints.sendTest("ID"),
    retryWebhookEndpointDeliveries: (c) => c.webhookEndpoints.retryDeliveries("ID", period),
    listWebhookDeliveries: (c) => c.webhookDeliveries.list(),
    getWebhookDelivery: (c) => c.webhookDeliveries.get("ID"),
    retryWebhookDelivery: (c) => c.webhookDeliveries.retry("ID"),
  };

  it("offers every operation an API key may use, and no other", () => {
    expect(Object.keys(CALLS).sort()).toEqual(forKeys.map(({ operationId }) => operationId).sort());
  });

  it.each(forKeys)("$operationId sends $request", async ({ operationId, request }) => {
    const { centrava, requests } = fakeApi([json({ object: "x", data: [], has_more: false, next_cursor: null })]);
    await CALLS[operationId]?.(centrava);
    const sent = requests[0] as Request;
    const path = new URL(sent.url).pathname;
    expect(`${sent.method} ${path}`).toBe(request.replace("{id}", "ID").replace("{asset}", "ASSET"));
  });
});
