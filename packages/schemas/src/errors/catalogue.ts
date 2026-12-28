// The error catalogue (docs/api/api-guidelines.md §7): every error the API can return has one
// entry here. Clients branch on `code`, so codes are never renamed or reused for something else;
// a retired code stays listed as deprecated. `docs/api/errors.md` is generated from this file.

export interface ErrorDefinition {
  /** HTTP status sent with this code. */
  readonly status: 400 | 401 | 403 | 404 | 409 | 413 | 415 | 422 | 429 | 500 | 503;
  /** Short, stable summary (the problem document's `title`). */
  readonly title: string;
  /** When the error happens and what the client should do, for the generated docs page. */
  readonly description: string;
}

export const ERROR_CATALOGUE = {
  invalid_request: {
    status: 400,
    title: "Invalid request",
    description:
      "The request could not be read: the body is not valid JSON, or a header is malformed or missing (a dashboard session must send `Centrava-Environment: testnet` or `mainnet`). Fix the request before retrying.",
  },
  validation_failed: {
    status: 400,
    title: "Validation failed",
    description:
      "One or more fields are missing or have the wrong format. `errors` lists each field with its own code. Fix the fields before retrying.",
  },
  unknown_parameter: {
    status: 400,
    title: "Unknown parameter",
    description:
      "The request contains a field or query parameter this endpoint does not accept. Centrava never ignores input silently, so a typo cannot change what a request does. `errors` names the unknown fields.",
  },
  invalid_id: {
    status: 400,
    title: "Invalid ID",
    description:
      "An ID is malformed or has the wrong prefix for where it is used (for example a `dep_` ID where a `cus_` ID is expected).",
  },
  invalid_amount: {
    status: 400,
    title: "Invalid amount",
    description:
      "An amount is not a string of whole raw units (`^[0-9]{1,39}$`), is out of range, or would need rounding. Amounts are never JSON numbers.",
  },
  unauthenticated: {
    status: 401,
    title: "Authentication required",
    description: "No valid API key or session was sent. Send `Authorization: Bearer ck_…` or sign in again.",
  },
  api_key_revoked: {
    status: 401,
    title: "API key revoked",
    description: "The API key was revoked. Create a new key in the dashboard.",
  },
  api_key_expired: {
    status: 401,
    title: "API key expired",
    description: "The API key has passed its expiry date. Create a new key in the dashboard.",
  },
  permission_denied: {
    status: 403,
    title: "Permission denied",
    description: "The API key or member does not have the permission this endpoint requires.",
  },
  environment_disabled: {
    status: 403,
    title: "Environment disabled",
    description: "The environment (for example mainnet) is not enabled for this organization.",
  },
  no_active_organization: {
    status: 403,
    title: "No active organization",
    description:
      "The signed-in member has not chosen an organization, or is not (or no longer) a member of the one chosen. Send `Centrava-Organization` with an organization you belong to, or choose one with `POST /v1/auth/organization/set-active`.",
  },
  two_factor_required: {
    status: 403,
    title: "Two-factor authentication required",
    description:
      "The organization requires two-factor authentication and the signed-in member has not turned it on. Enable it in the dashboard's security settings, then sign in again.",
  },
  reauthentication_required: {
    status: 403,
    title: "Recent sign-in required",
    description:
      "This action (for example creating an API key) needs a sign-in from the last 10 minutes. Sign in again, then retry.",
  },
  origin_not_allowed: {
    status: 403,
    title: "Origin not allowed",
    description:
      "A request that changes data was sent with the session cookie from a page outside the Centrava dashboard. Browsers send the `Origin` header; it must be the dashboard's address. Server integrations should use an API key instead.",
  },
  resource_not_found: {
    status: 404,
    title: "Resource not found",
    description:
      "The object does not exist, or it belongs to another organization or environment. Centrava never confirms that another tenant's object exists.",
  },
  route_not_found: {
    status: 404,
    title: "Route not found",
    description: "No endpoint matches this method and path. Check the API reference.",
  },
  conflict: {
    status: 409,
    title: "Conflict",
    description:
      "The request conflicts with the current state of the resource. Fetch the resource and retry if still needed.",
  },
  idempotency_key_missing: {
    status: 400,
    title: "Idempotency key is missing",
    description:
      'This endpoint needs an `Idempotency-Key` header, for example `Idempotency-Key: "8e03978e-40d5-43e8-bc93-6894a57f9324"`. Generate a new random value (a UUID) for each new request and reuse it only to retry that request.',
  },
  idempotency_key_reused: {
    status: 422,
    title: "Idempotency key reused with a different request",
    description:
      "The `Idempotency-Key` was already used in the last 24 hours with a different path or body. Use a new key for a new request.",
  },
  idempotency_request_in_progress: {
    status: 409,
    title: "Request with this idempotency key is in progress",
    description:
      "Another request with the same `Idempotency-Key` has not finished yet. Retry after a short delay; you will then get its stored response.",
  },
  external_ref_taken: {
    status: 409,
    title: "External reference already used",
    description: "Another object in this organization and environment already has this `external_ref`.",
  },
  destination_already_registered: {
    status: 409,
    title: "Destination already registered",
    description:
      "This address is already registered as a destination on this network, by your organization or another one (Centrava does not say which). An address can belong to one organization only, so deposits to it are never shown to two tenants. If you control the address and did not register it, contact support.",
  },
  destination_archived: {
    status: 409,
    title: "Destination archived",
    description:
      "The destination is archived and can no longer be changed. Payments to it are still recorded. Register a new destination instead.",
  },
  destination_paused: {
    status: 409,
    title: "Destination paused",
    description:
      "The destination's status is `allocation_paused`: it gives out no new deposit addresses. Existing addresses keep working. Set it back to `active`, or use another destination.",
  },
  exception_closed: {
    status: 409,
    title: "Exception closed",
    description:
      "The exception is resolved or dismissed, which is final, so its status cannot change. You can still add a note. If the problem happens again, a new exception opens.",
  },
  last_owner: {
    status: 409,
    title: "Last owner",
    description:
      "The organization must keep at least one owner, so its only owner cannot be removed or given another role. Make someone else an owner first.",
  },
  member_exists: {
    status: 409,
    title: "Already a member",
    description:
      "The address belongs to someone who is already a member of the organization. Change their role instead.",
  },
  invitation_pending: {
    status: 409,
    title: "Invitation already pending",
    description:
      "This address already has a pending invitation to the organization. Cancel it to send a new one (for example with another role).",
  },
  invitation_not_pending: {
    status: 409,
    title: "Invitation not pending",
    description:
      "The invitation was already accepted or declined, so it cannot be cancelled. Remove the member instead.",
  },
  webhook_endpoint_archived: {
    status: 409,
    title: "Webhook endpoint archived",
    description:
      "The webhook endpoint was deleted (archived) and can no longer be changed, rotated or tested. Its delivery log is kept. Create a new endpoint instead.",
  },
  webhook_endpoint_disabled: {
    status: 409,
    title: "Webhook endpoint disabled",
    description:
      "The webhook endpoint is `disabled` or `auto_disabled`, so it receives nothing, test events included. Enable it first (`PATCH` with `status: enabled`).",
  },
  destination_limit_reached: {
    status: 409,
    title: "Too many destinations",
    description:
      "The organization has 25 destinations in this environment. Archived ones count, because Centrava keeps watching them for late payments. One vault can serve all your customers, so more are rarely needed; if you do need more, contact support.",
  },
  webhook_endpoint_limit_reached: {
    status: 409,
    title: "Too many webhook endpoints",
    description:
      "The organization has 16 webhook endpoints in this environment that are not archived. Delete one you no longer use, or send several event types to one endpoint.",
  },
  reconciliation_limit_reached: {
    status: 409,
    title: "Too many reconciliation runs in progress",
    description:
      "5 reconciliation runs are in progress in this environment. Wait for one to finish (usually seconds), then try again.",
  },
  invitation_limit_reached: {
    status: 409,
    title: "Too many invitations",
    description:
      "The organization has 50 pending invitations that have not expired, or sent 50 within the last 24 hours (cancelled ones included). `detail` says which. Cancel some or wait for people to accept; the daily limit frees up by itself.",
  },
  two_factor_setup_required: {
    status: 409,
    title: "Turn on two-factor authentication first",
    description:
      "You cannot require two-factor authentication for the organization before turning it on for your own account: you would lock yourself out.",
  },
  customer_archived: {
    status: 409,
    title: "Customer archived",
    description:
      "The customer is archived and gets no new deposit addresses. Their existing addresses keep working. Set the customer back to `active` first.",
  },
  payload_too_large: {
    status: 413,
    title: "Payload too large",
    description: "The request body is larger than the API accepts (100 KB).",
  },
  unsupported_media_type: {
    status: 415,
    title: "Unsupported media type",
    description: "Request bodies must be JSON, sent with `Content-Type: application/json`.",
  },
  destination_not_found_on_chain: {
    status: 422,
    title: "Destination not found on chain",
    description: "The destination address or contract does not exist on the selected Stellar network.",
  },
  destination_unsupported: {
    status: 422,
    title: "Destination not supported",
    description:
      "The contract exists but cannot be a destination: it is a token contract (a Stellar Asset Contract), or its code is stored in a way Centrava does not support. Register the vault contract that receives the deposits.",
  },
  asset_not_allowed: {
    status: 422,
    title: "Asset not allowed",
    description: "The asset is not on the allow-list for this destination or environment.",
  },
  webhook_url_not_allowed: {
    status: 422,
    title: "Webhook URL not allowed",
    description:
      "Centrava will not send webhooks to this URL. It must be `https://` on port 443 or 8443, with no user name or password, and its host name must resolve to public addresses only (not private, loopback, link-local or cloud-metadata ones, and not a name such as `localhost`). The `detail` says which rule failed. If the host name did not resolve, check it and retry.",
  },
  routing_strategy_unsupported: {
    status: 422,
    title: "Routing strategy unsupported",
    description: "The destination's routing strategy cannot be used for this operation.",
  },
  rate_limited: {
    status: 429,
    title: "Too many requests",
    description: "The rate limit was exceeded. Wait for the number of seconds in `Retry-After`, then retry.",
  },
  internal_error: {
    status: 500,
    title: "Internal error",
    description:
      "Something went wrong on Centrava's side. The error was logged with the `request_id`; quote it when you report the problem. Safe to retry with the same `Idempotency-Key`.",
  },
  service_unavailable: {
    status: 503,
    title: "Service unavailable",
    description: "Centrava cannot serve the request right now (for example during maintenance). Retry with backoff.",
  },
} as const satisfies Record<string, ErrorDefinition>;

export type ErrorCode = keyof typeof ERROR_CATALOGUE;

export const ERROR_CODES = Object.keys(ERROR_CATALOGUE) as ErrorCode[];

/**
 * Base of each problem's `type` URI. It points at the generated catalogue page on GitHub until the
 * documentation site (`/errors` there) has a public address; the code is the page anchor.
 */
export const ERROR_TYPE_BASE_URL = "https://github.com/soumen0818/CENTRAVA/blob/main/docs/api/errors.md#";

export function errorTypeUri(code: ErrorCode): string {
  return `${ERROR_TYPE_BASE_URL}${code}`;
}

export function isErrorCode(value: string): value is ErrorCode {
  return Object.hasOwn(ERROR_CATALOGUE, value);
}
