<!-- Generated from packages/schemas/src/errors/catalogue.ts by `pnpm api:contract`. Do not edit. -->

# API error catalogue

Every error response is an RFC 9457 problem document, sent with
`Content-Type: application/problem+json`:

```json
{
  "type": "https://github.com/soumen0818/CENTRAVA/blob/main/docs/api/errors.md#validation_failed",
  "title": "Validation failed",
  "status": 400,
  "code": "validation_failed",
  "detail": "1 field failed validation.",
  "request_id": "req_01jfzq3v8se6fa5gq2k1v0m3xd",
  "errors": [{ "field": "body.customer", "code": "required", "message": "Required" }]
}
```

- Branch on `code`. It never changes meaning. `title` and `detail` are for people and may change.
- `request_id` is also in the `Centrava-Request-Id` response header. Quote it when you report a problem.
- `errors` lists individual fields (`body.…`, `query.…`, `params.…`) with a field code:
  `required`, `invalid_type`, `invalid_format`, `invalid_value`, `too_small`, `too_big`, `unknown_field` or `invalid`.

| Code | HTTP | Title |
|---|---|---|
| [`invalid_request`](#invalid_request) | 400 | Invalid request |
| [`validation_failed`](#validation_failed) | 400 | Validation failed |
| [`unknown_parameter`](#unknown_parameter) | 400 | Unknown parameter |
| [`invalid_id`](#invalid_id) | 400 | Invalid ID |
| [`invalid_amount`](#invalid_amount) | 400 | Invalid amount |
| [`unauthenticated`](#unauthenticated) | 401 | Authentication required |
| [`api_key_revoked`](#api_key_revoked) | 401 | API key revoked |
| [`api_key_expired`](#api_key_expired) | 401 | API key expired |
| [`permission_denied`](#permission_denied) | 403 | Permission denied |
| [`environment_disabled`](#environment_disabled) | 403 | Environment disabled |
| [`no_active_organization`](#no_active_organization) | 403 | No active organization |
| [`two_factor_required`](#two_factor_required) | 403 | Two-factor authentication required |
| [`reauthentication_required`](#reauthentication_required) | 403 | Recent sign-in required |
| [`origin_not_allowed`](#origin_not_allowed) | 403 | Origin not allowed |
| [`resource_not_found`](#resource_not_found) | 404 | Resource not found |
| [`route_not_found`](#route_not_found) | 404 | Route not found |
| [`conflict`](#conflict) | 409 | Conflict |
| [`idempotency_key_missing`](#idempotency_key_missing) | 400 | Idempotency key is missing |
| [`idempotency_key_reused`](#idempotency_key_reused) | 422 | Idempotency key reused with a different request |
| [`idempotency_request_in_progress`](#idempotency_request_in_progress) | 409 | Request with this idempotency key is in progress |
| [`external_ref_taken`](#external_ref_taken) | 409 | External reference already used |
| [`destination_already_registered`](#destination_already_registered) | 409 | Destination already registered |
| [`destination_archived`](#destination_archived) | 409 | Destination archived |
| [`destination_paused`](#destination_paused) | 409 | Destination paused |
| [`exception_closed`](#exception_closed) | 409 | Exception closed |
| [`last_owner`](#last_owner) | 409 | Last owner |
| [`member_exists`](#member_exists) | 409 | Already a member |
| [`invitation_pending`](#invitation_pending) | 409 | Invitation already pending |
| [`invitation_not_pending`](#invitation_not_pending) | 409 | Invitation not pending |
| [`webhook_endpoint_archived`](#webhook_endpoint_archived) | 409 | Webhook endpoint archived |
| [`webhook_endpoint_disabled`](#webhook_endpoint_disabled) | 409 | Webhook endpoint disabled |
| [`destination_limit_reached`](#destination_limit_reached) | 409 | Too many destinations |
| [`webhook_endpoint_limit_reached`](#webhook_endpoint_limit_reached) | 409 | Too many webhook endpoints |
| [`reconciliation_limit_reached`](#reconciliation_limit_reached) | 409 | Too many reconciliation runs in progress |
| [`invitation_limit_reached`](#invitation_limit_reached) | 409 | Too many invitations |
| [`two_factor_setup_required`](#two_factor_setup_required) | 409 | Turn on two-factor authentication first |
| [`customer_archived`](#customer_archived) | 409 | Customer archived |
| [`payload_too_large`](#payload_too_large) | 413 | Payload too large |
| [`unsupported_media_type`](#unsupported_media_type) | 415 | Unsupported media type |
| [`destination_not_found_on_chain`](#destination_not_found_on_chain) | 422 | Destination not found on chain |
| [`destination_unsupported`](#destination_unsupported) | 422 | Destination not supported |
| [`asset_not_allowed`](#asset_not_allowed) | 422 | Asset not allowed |
| [`webhook_url_not_allowed`](#webhook_url_not_allowed) | 422 | Webhook URL not allowed |
| [`routing_strategy_unsupported`](#routing_strategy_unsupported) | 422 | Routing strategy unsupported |
| [`rate_limited`](#rate_limited) | 429 | Too many requests |
| [`internal_error`](#internal_error) | 500 | Internal error |
| [`service_unavailable`](#service_unavailable) | 503 | Service unavailable |

## invalid_request

**HTTP 400: Invalid request**

The request could not be read: the body is not valid JSON, or a header is malformed or missing (a dashboard session must send `Centrava-Environment: testnet` or `mainnet`). Fix the request before retrying.

## validation_failed

**HTTP 400: Validation failed**

One or more fields are missing or have the wrong format. `errors` lists each field with its own code. Fix the fields before retrying.

## unknown_parameter

**HTTP 400: Unknown parameter**

The request contains a field or query parameter this endpoint does not accept. Centrava never ignores input silently, so a typo cannot change what a request does. `errors` names the unknown fields.

## invalid_id

**HTTP 400: Invalid ID**

An ID is malformed or has the wrong prefix for where it is used (for example a `dep_` ID where a `cus_` ID is expected).

## invalid_amount

**HTTP 400: Invalid amount**

An amount is not a string of whole raw units (`^[0-9]{1,39}$`), is out of range, or would need rounding. Amounts are never JSON numbers.

## unauthenticated

**HTTP 401: Authentication required**

No valid API key or session was sent. Send `Authorization: Bearer ck_…` or sign in again.

## api_key_revoked

**HTTP 401: API key revoked**

The API key was revoked. Create a new key in the dashboard.

## api_key_expired

**HTTP 401: API key expired**

The API key has passed its expiry date. Create a new key in the dashboard.

## permission_denied

**HTTP 403: Permission denied**

The API key or member does not have the permission this endpoint requires.

## environment_disabled

**HTTP 403: Environment disabled**

The environment (for example mainnet) is not enabled for this organization.

## no_active_organization

**HTTP 403: No active organization**

The signed-in member has not chosen an organization, or is not (or no longer) a member of the one chosen. Send `Centrava-Organization` with an organization you belong to, or choose one with `POST /v1/auth/organization/set-active`.

## two_factor_required

**HTTP 403: Two-factor authentication required**

The organization requires two-factor authentication and the signed-in member has not turned it on. Enable it in the dashboard's security settings, then sign in again.

## reauthentication_required

**HTTP 403: Recent sign-in required**

This action (for example creating an API key) needs a sign-in from the last 10 minutes. Sign in again, then retry.

## origin_not_allowed

**HTTP 403: Origin not allowed**

A request that changes data was sent with the session cookie from a page outside the Centrava dashboard. Browsers send the `Origin` header; it must be the dashboard's address. Server integrations should use an API key instead.

## resource_not_found

**HTTP 404: Resource not found**

The object does not exist, or it belongs to another organization or environment. Centrava never confirms that another tenant's object exists.

## route_not_found

**HTTP 404: Route not found**

No endpoint matches this method and path. Check the API reference.

## conflict

**HTTP 409: Conflict**

The request conflicts with the current state of the resource. Fetch the resource and retry if still needed.

## idempotency_key_missing

**HTTP 400: Idempotency key is missing**

This endpoint needs an `Idempotency-Key` header, for example `Idempotency-Key: "8e03978e-40d5-43e8-bc93-6894a57f9324"`. Generate a new random value (a UUID) for each new request and reuse it only to retry that request.

## idempotency_key_reused

**HTTP 422: Idempotency key reused with a different request**

The `Idempotency-Key` was already used in the last 24 hours with a different path or body. Use a new key for a new request.

## idempotency_request_in_progress

**HTTP 409: Request with this idempotency key is in progress**

Another request with the same `Idempotency-Key` has not finished yet. Retry after a short delay; you will then get its stored response.

## external_ref_taken

**HTTP 409: External reference already used**

Another object in this organization and environment already has this `external_ref`.

## destination_already_registered

**HTTP 409: Destination already registered**

This address is already registered as a destination on this network, by your organization or another one (Centrava does not say which). An address can belong to one organization only, so deposits to it are never shown to two tenants. If you control the address and did not register it, contact support.

## destination_archived

**HTTP 409: Destination archived**

The destination is archived and can no longer be changed. Payments to it are still recorded. Register a new destination instead.

## destination_paused

**HTTP 409: Destination paused**

The destination's status is `allocation_paused`: it gives out no new deposit addresses. Existing addresses keep working. Set it back to `active`, or use another destination.

## exception_closed

**HTTP 409: Exception closed**

The exception is resolved or dismissed, which is final, so its status cannot change. You can still add a note. If the problem happens again, a new exception opens.

## last_owner

**HTTP 409: Last owner**

The organization must keep at least one owner, so its only owner cannot be removed or given another role. Make someone else an owner first.

## member_exists

**HTTP 409: Already a member**

The address belongs to someone who is already a member of the organization. Change their role instead.

## invitation_pending

**HTTP 409: Invitation already pending**

This address already has a pending invitation to the organization. Cancel it to send a new one (for example with another role).

## invitation_not_pending

**HTTP 409: Invitation not pending**

The invitation was already accepted or declined, so it cannot be cancelled. Remove the member instead.

## webhook_endpoint_archived

**HTTP 409: Webhook endpoint archived**

The webhook endpoint was deleted (archived) and can no longer be changed, rotated or tested. Its delivery log is kept. Create a new endpoint instead.

## webhook_endpoint_disabled

**HTTP 409: Webhook endpoint disabled**

The webhook endpoint is `disabled` or `auto_disabled`, so it receives nothing, test events included. Enable it first (`PATCH` with `status: enabled`).

## destination_limit_reached

**HTTP 409: Too many destinations**

The organization has 25 destinations in this environment. Archived ones count, because Centrava keeps watching them for late payments. One vault can serve all your customers, so more are rarely needed; if you do need more, contact support.

## webhook_endpoint_limit_reached

**HTTP 409: Too many webhook endpoints**

The organization has 16 webhook endpoints in this environment that are not archived. Delete one you no longer use, or send several event types to one endpoint.

## reconciliation_limit_reached

**HTTP 409: Too many reconciliation runs in progress**

5 reconciliation runs are in progress in this environment. Wait for one to finish (usually seconds), then try again.

## invitation_limit_reached

**HTTP 409: Too many invitations**

The organization has 50 pending invitations that have not expired, or sent 50 within the last 24 hours (cancelled ones included). `detail` says which. Cancel some or wait for people to accept; the daily limit frees up by itself.

## two_factor_setup_required

**HTTP 409: Turn on two-factor authentication first**

You cannot require two-factor authentication for the organization before turning it on for your own account: you would lock yourself out.

## customer_archived

**HTTP 409: Customer archived**

The customer is archived and gets no new deposit addresses. Their existing addresses keep working. Set the customer back to `active` first.

## payload_too_large

**HTTP 413: Payload too large**

The request body is larger than the API accepts (100 KB).

## unsupported_media_type

**HTTP 415: Unsupported media type**

Request bodies must be JSON, sent with `Content-Type: application/json`.

## destination_not_found_on_chain

**HTTP 422: Destination not found on chain**

The destination address or contract does not exist on the selected Stellar network.

## destination_unsupported

**HTTP 422: Destination not supported**

The contract exists but cannot be a destination: it is a token contract (a Stellar Asset Contract), or its code is stored in a way Centrava does not support. Register the vault contract that receives the deposits.

## asset_not_allowed

**HTTP 422: Asset not allowed**

The asset is not on the allow-list for this destination or environment.

## webhook_url_not_allowed

**HTTP 422: Webhook URL not allowed**

Centrava will not send webhooks to this URL. It must be `https://` on port 443 or 8443, with no user name or password, and its host name must resolve to public addresses only (not private, loopback, link-local or cloud-metadata ones, and not a name such as `localhost`). The `detail` says which rule failed. If the host name did not resolve, check it and retry.

## routing_strategy_unsupported

**HTTP 422: Routing strategy unsupported**

The destination's routing strategy cannot be used for this operation.

## rate_limited

**HTTP 429: Too many requests**

The rate limit was exceeded. Wait for the number of seconds in `Retry-After`, then retry.

## internal_error

**HTTP 500: Internal error**

Something went wrong on Centrava's side. The error was logged with the `request_id`; quote it when you report the problem. Safe to retry with the same `Idempotency-Key`.

## service_unavailable

**HTTP 503: Service unavailable**

Centrava cannot serve the request right now (for example during maintenance). Retry with backoff.
