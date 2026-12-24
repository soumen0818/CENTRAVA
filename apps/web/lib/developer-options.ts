// Plain-language names for what developers choose from: event types, key permissions and presets.
// The types come from the API contract, so a new event type or permission without a name here does
// not compile. Kept apart from @centrava/schemas so the browser does not load the whole contract.
import type { ApiKey, Event, WebhookAttempt } from "@centrava/sdk/api";

export type EventType = Event["type"];
export type KeyPermission = ApiKey["permissions"][number];

export const EVENT_TYPES: Readonly<Record<EventType, string>> = {
  "deposit.credited": "A deposit was added to a customer's balance",
  "deposit.unmatched": "A deposit arrived that names no known customer",
  "outflow.detected": "Tokens left a destination",
  "reconciliation.completed": "A reconciliation finished",
  "exception.opened": "Something needs a person to look at it",
  "exception.resolved": "An exception was closed",
};

export const isEventType = (value: string): value is EventType => Object.hasOwn(EVENT_TYPES, value);

export const KEY_PERMISSIONS: Readonly<Record<KeyPermission, string>> = {
  "org:read": "See the organization (every key needs this to check itself)",
  "destinations:read": "See destinations",
  "destinations:write": "Add and change destinations",
  "customers:read": "See customers",
  "customers:write": "Create and change customers",
  "deposit_addresses:read": "See deposit addresses",
  "deposit_addresses:write": "Create and disable deposit addresses",
  "deposits:read": "See deposits",
  "outflows:read": "See outflows",
  "outflows:write": "Change outflows",
  "balances:read": "See balances",
  "ledger:read": "See ledger entries",
  "reconciliation:read": "See reconciliations",
  "reconciliation:run": "Run a reconciliation",
  "exceptions:read": "See exceptions",
  "events:read": "Read the event log",
  "webhooks:read": "See webhook endpoints and deliveries",
  "webhooks:write": "Manage webhook endpoints and retry deliveries",
  "indexer:read": "See whether the indexer is up to date",
};

const ALL = Object.keys(KEY_PERMISSIONS) as KeyPermission[];

export interface KeyPreset {
  readonly label: string;
  readonly description: string;
  readonly permissions: readonly KeyPermission[];
}

export const KEY_PRESETS = {
  deposit_integration: {
    label: "Deposit integration",
    description: "Create customers and deposit addresses; read deposits, balances and events. Right for most backends.",
    permissions: [
      "org:read",
      "customers:read",
      "customers:write",
      "deposit_addresses:read",
      "deposit_addresses:write",
      "deposits:read",
      "balances:read",
      "events:read",
    ],
  },
  read_only: {
    label: "Read only",
    description: "See everything a key may see; change nothing. For reports and monitoring.",
    permissions: ALL.filter((permission) => permission.endsWith(":read")),
  },
  full_access: {
    label: "Full access",
    description: "Everything a key may do, including destinations and webhooks.",
    permissions: ALL,
  },
} as const satisfies Record<string, KeyPreset>;

export type PresetName = keyof typeof KEY_PRESETS;

/** "Read only" when a key's permissions are exactly a preset's, else null. */
export function presetLabel(permissions: readonly KeyPermission[]): string | null {
  const held = new Set(permissions);
  const match = Object.values(KEY_PRESETS).find(
    (preset) => preset.permissions.length === held.size && preset.permissions.every((p) => held.has(p)),
  );
  return match?.label ?? null;
}

const ATTEMPT_ERRORS: Record<string, string> = {
  timeout: "No answer within 10 seconds",
  connection: "The connection was refused or dropped",
  tls: "The HTTPS certificate or handshake is not valid",
  dns: "The host name could not be found",
  ssrf_blocked: "The URL now points at a private address, so nothing was sent",
  secret_unavailable: "Centrava could not read the signing secret, so nothing was sent",
};

/** What came of one attempt, in words. */
export function attemptResult({
  response_status,
  error_code,
}: Pick<WebhookAttempt, "response_status" | "error_code">): string {
  if (response_status !== null) return `Answered ${response_status}`;
  return error_code === null ? "No answer" : (ATTEMPT_ERRORS[error_code] ?? error_code);
}
