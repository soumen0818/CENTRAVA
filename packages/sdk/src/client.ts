import { apiKeyAuth } from "./api.js";
import { createClient } from "./generated/client/index.js";
import { Account } from "./resources/account.js";
import { Assets } from "./resources/assets.js";
import { Customers } from "./resources/customers.js";
import { DepositAddresses } from "./resources/deposit-addresses.js";
import { Deposits } from "./resources/deposits.js";
import { Destinations } from "./resources/destinations.js";
import { Events } from "./resources/events.js";
import { Exceptions } from "./resources/exceptions.js";
import { Ledger } from "./resources/ledger.js";
import { Outflows } from "./resources/outflows.js";
import { ReconciliationRuns } from "./resources/reconciliation-runs.js";
import { WebhookDeliveries } from "./resources/webhook-deliveries.js";
import { WebhookEndpoints } from "./resources/webhook-endpoints.js";
import { Transport } from "./transport.js";
import { VERSION } from "./version.js";

export interface CentravaOptions {
  /** `ck_test_…`, from the dashboard. It decides the organization and the environment. */
  apiKey: string;
  /** The API's address without `/v1`, for example `http://localhost:4000`. */
  baseUrl: string;
  /** For each attempt. Default: 30 seconds. */
  timeoutMs?: number | undefined;
  /** How often a failed request is tried again when that is safe. Default: 2. */
  maxRetries?: number | undefined;
  /** Another `fetch`, for a proxy or for tests. */
  fetch?: typeof fetch | undefined;
  /** Allows `http://` to other machines, for a private network. The key then travels unencrypted. */
  allowInsecureHttp?: boolean | undefined;
  /** An API key in a web page can be read by every visitor. */
  dangerouslyAllowBrowser?: boolean | undefined;
}

/** The Centrava API with one API key. Create it once and share it. */
export class Centrava {
  readonly account: Account;
  readonly assets: Assets;
  readonly customers: Customers;
  readonly depositAddresses: DepositAddresses;
  readonly deposits: Deposits;
  readonly destinations: Destinations;
  readonly events: Events;
  readonly exceptions: Exceptions;
  readonly ledger: Ledger;
  readonly outflows: Outflows;
  readonly reconciliationRuns: ReconciliationRuns;
  readonly webhookDeliveries: WebhookDeliveries;
  readonly webhookEndpoints: WebhookEndpoints;

  constructor(options: CentravaOptions) {
    if ("window" in globalThis && "document" in globalThis && options.dangerouslyAllowBrowser !== true) {
      throw new TypeError(
        "The Centrava SDK is for servers: in a browser, every visitor could read the API key. Call it from your backend.",
      );
    }
    const client = createClient({
      baseUrl: checkBaseUrl(options.baseUrl, options.allowInsecureHttp === true),
      auth: apiKeyAuth(checkApiKey(options.apiKey)),
      headers: { "User-Agent": `centrava-sdk-js/${VERSION}` },
      // The API never redirects. Following one could turn a POST into a GET, or leave the server.
      redirect: "manual",
      parseAs: "json",
      ...(options.fetch ? { fetch: options.fetch } : {}),
    });
    const transport = new Transport(client, {
      timeoutMs: options.timeoutMs ?? 30_000,
      maxRetries: options.maxRetries ?? 2,
    });
    this.account = new Account(transport);
    this.assets = new Assets(transport);
    this.customers = new Customers(transport);
    this.depositAddresses = new DepositAddresses(transport);
    this.deposits = new Deposits(transport);
    this.destinations = new Destinations(transport);
    this.events = new Events(transport);
    this.exceptions = new Exceptions(transport);
    this.ledger = new Ledger(transport);
    this.outflows = new Outflows(transport);
    this.reconciliationRuns = new ReconciliationRuns(transport);
    this.webhookDeliveries = new WebhookDeliveries(transport);
    this.webhookEndpoints = new WebhookEndpoints(transport);
  }
}

/** The messages never contain the key. */
function checkApiKey(key: string): string {
  if (typeof key !== "string" || key === "") throw new TypeError("apiKey is missing");
  if (!/^ck_(test|live)_[0-9A-Za-z_]+$/.test(key)) {
    throw new TypeError("apiKey must start with ck_test_ or ck_live_ and have no spaces or line breaks");
  }
  return key;
}

const LOOPBACK = new Set(["localhost", "127.0.0.1", "[::1]"]);

function checkBaseUrl(value: string, allowInsecureHttp: boolean): string {
  if (typeof value !== "string" || !URL.canParse(value)) {
    throw new TypeError("baseUrl must be the API's address, for example http://localhost:4000");
  }
  const url = new URL(value);
  if (url.protocol !== "https:" && url.protocol !== "http:") throw new TypeError("baseUrl must start with https://");
  if (url.protocol === "http:" && !LOOPBACK.has(url.hostname) && !allowInsecureHttp) {
    throw new TypeError(
      "baseUrl uses http://, which would send the API key unencrypted. Use https://, or allowInsecureHttp on a private network.",
    );
  }
  if (url.username !== "" || url.password !== "" || url.search !== "" || url.hash !== "") {
    throw new TypeError("baseUrl must have no user name, query or fragment");
  }
  const base = `${url.origin}${url.pathname}`.replace(/\/+$/, "");
  if (base.endsWith("/v1")) throw new TypeError("leave /v1 out of baseUrl: the SDK adds it");
  return base;
}
