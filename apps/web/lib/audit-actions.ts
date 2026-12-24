// The audit log in plain language. A test keeps this list identical to the API's.
import type { AuditLog } from "@centrava/sdk/api";

export type AuditActionName = AuditLog["action"];

export const AUDIT_ACTIONS: Readonly<Record<AuditActionName, string>> = {
  "auth.sign_in.failed": "Failed to sign in repeatedly",
  "auth.two_factor.enabled": "Turned on two-factor authentication",
  "auth.two_factor.disabled": "Turned off two-factor authentication",
  "session.revoked": "Signed out a session",
  "member.invited": "Invited someone",
  "member.invitation_canceled": "Cancelled an invitation",
  "member.joined": "Joined the organization",
  "member.removed": "Removed a member",
  "member.role_changed": "Changed a member's role",
  "org.settings_changed": "Changed the organization's settings",
  "org.mainnet_enabled": "Enabled mainnet",
  "api_key.created": "Created an API key",
  "api_key.revoked": "Revoked an API key",
  "webhook_endpoint.created": "Added a webhook endpoint",
  "webhook_endpoint.updated": "Changed a webhook endpoint",
  "webhook_endpoint.deleted": "Deleted a webhook endpoint",
  "webhook_endpoint.secret_rotated": "Rotated a webhook signing secret",
  "webhook_delivery.manual_retry": "Retried webhook deliveries",
  "destination.created": "Added a destination",
  "destination.updated": "Changed a destination",
  "destination.archived": "Archived a destination",
  "destination.asset_allowed": "Accepted an asset on a destination",
  "destination.asset_disallowed": "Stopped accepting an asset on a destination",
  "deposit_address.disabled": "Disabled a deposit address",
  "deposit.manually_attributed": "Assigned a deposit by hand",
  "outflow.classified": "Classified an outflow",
  "ledger.adjustment_created": "Created a ledger adjustment",
  "reconciliation.run_started": "Started a reconciliation",
  "exception.status_changed": "Changed an exception's status",
  "indexer.replay_requested": "Asked to read past ledgers again",
  "indexer.stream_resumed": "Resumed reading the network",
};

/** Actions nothing records yet: offering them as filters would only ever show an empty list. */
const NOT_RECORDED: ReadonlySet<AuditActionName> = new Set<AuditActionName>([
  "auth.sign_in.failed",
  "org.mainnet_enabled",
  "deposit.manually_attributed",
  "outflow.classified",
  "ledger.adjustment_created",
  "reconciliation.run_started",
]);

export const AUDIT_ACTION_OPTIONS: readonly (readonly [AuditActionName, string])[] = (
  Object.entries(AUDIT_ACTIONS) as [AuditActionName, string][]
).filter(([action]) => !NOT_RECORDED.has(action));
