// The quick start (ux §3.2): what is done is read from the API, never stored, and the commands are
// ready to paste. They use cURL because the SDK is not published yet.
import { type Client, listApiKeys, listDeposits, listWebhookDeliveries, listWebhookEndpoints } from "@centrava/sdk/api";
import { unwrap } from "./api-problem";
import { loadSetup, type Setup } from "./setup-progress";

export interface QuickStart {
  /** Null: this member may not see API keys, so it is unknown. */
  readonly keys: { readonly active: boolean; readonly used: boolean } | null;
  readonly setup: Setup;
  readonly credited: boolean;
  /** Null: this member may not see webhooks. */
  readonly webhooks: { readonly endpoint: boolean; readonly delivered: boolean } | null;
}

const PAGE = "100";

export async function loadQuickStart(client: Client, permissions: ReadonlySet<string>): Promise<QuickStart> {
  const loadWebhooks = async () => {
    const [endpoints, delivered] = await Promise.all([
      unwrap(listWebhookEndpoints({ client, query: { limit: PAGE } })),
      unwrap(listWebhookDeliveries({ client, query: { status: ["succeeded"], limit: "1" } })),
    ]);
    return {
      endpoint: endpoints.data.some((endpoint) => endpoint.status === "enabled"),
      delivered: delivered.data.length > 0,
    };
  };
  const [keys, setup, credited, webhooks] = await Promise.all([
    permissions.has("api_keys:read") ? unwrap(listApiKeys({ client, query: { limit: PAGE } })) : null,
    loadSetup(client),
    unwrap(listDeposits({ client, query: { status: "credited", limit: "1" } })),
    permissions.has("webhooks:read") ? loadWebhooks() : null,
  ]);
  return {
    keys: keys && {
      active: keys.data.some((key) => key.status === "active"),
      used: keys.data.some((key) => key.last_used_at !== null),
    },
    setup,
    credited: credited.data.length > 0,
    webhooks,
  };
}

export function isFinished({ keys, setup, credited, webhooks }: QuickStart): boolean {
  return Boolean(keys?.active && keys.used && setup.customer && setup.address && credited && webhooks?.delivered);
}

/** `read -s` keeps the key off the screen and out of the shell's history. */
export function connectCommands(apiUrl: string | null): string {
  return [
    `export CENTRAVA_API_URL="${apiUrl ?? "https://YOUR-CENTRAVA-API"}"`,
    "read -rs CENTRAVA_API_KEY && export CENTRAVA_API_KEY",
  ].join("\n");
}

const AUTHORIZATION = '-H "Authorization: Bearer $CENTRAVA_API_KEY"';

export const WHOAMI_COMMAND = `curl "$CENTRAVA_API_URL/v1/whoami" ${AUTHORIZATION}`;

function post(path: string, body: object, ...headers: string[]): string {
  return [
    `curl "$CENTRAVA_API_URL${path}" ${AUTHORIZATION}`,
    ...["Content-Type: application/json", ...headers].map((header) => `-H "${header}"`),
    `-d '${JSON.stringify(body)}'`,
  ].join(" \\\n  ");
}

export const CREATE_CUSTOMER_COMMAND = post("/v1/customers", { external_ref: "user_42" });

export function createAddressCommand(customer: string | null, destination: string | null): string {
  const customerId = customer ?? "cus_…";
  return post(
    "/v1/deposit-addresses",
    { customer: customerId, destination: destination ?? "dst_…" },
    // One address per customer and destination, so a repeat of this command changes nothing.
    `Idempotency-Key: first-address-${customerId}`,
  );
}

/** Checked against the installed `standardwebhooks` (the Standard Webhooks reference library). */
export const VERIFY_SAMPLE = `// npm install express standardwebhooks
import express from "express";
import { Webhook } from "standardwebhooks";

const webhook = new Webhook(process.env.CENTRAVA_WEBHOOK_SECRET); // whsec_…
const app = express();

// The signature covers the exact bytes sent, so the body must stay raw.
app.post("/webhooks/centrava", express.raw({ type: "application/json" }), (req, res) => {
  let event;
  try {
    event = webhook.verify(req.body, req.headers);
  } catch {
    return res.sendStatus(400); // not from Centrava, or too old
  }
  // The same event can arrive twice: save event.id first, and skip it if you already have it.
  console.log(event.id, event.type);
  res.sendStatus(204);
});

app.listen(3000);`;
