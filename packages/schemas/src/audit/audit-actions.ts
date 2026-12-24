// Every action that must leave an audit entry (security-architecture.md §4). The value says whether
// the API records it today, or which task brings the feature (and then its audit entry, with a
// test). Mainnet is enabled per organization only after the mainnet gate (P12). A test keeps this list and the table in §4 identical.
import type { IdPrefix } from "@centrava/core";

export const AUDIT_ACTIONS = {
  "auth.sign_in.failed": "Beta",
  "auth.two_factor.enabled": "recorded",
  "auth.two_factor.disabled": "recorded",
  "session.revoked": "recorded",
  "member.invited": "recorded",
  "member.invitation_canceled": "recorded",
  "member.joined": "recorded",
  "member.removed": "recorded",
  "member.role_changed": "recorded",
  "org.settings_changed": "recorded",
  "org.mainnet_enabled": "P12",
  "api_key.created": "recorded",
  "api_key.revoked": "recorded",
  "webhook_endpoint.created": "recorded",
  "webhook_endpoint.updated": "recorded",
  "webhook_endpoint.deleted": "recorded",
  "webhook_endpoint.secret_rotated": "recorded",
  "webhook_delivery.manual_retry": "recorded",
  "destination.created": "recorded",
  "destination.updated": "recorded",
  "destination.archived": "recorded",
  "destination.asset_allowed": "recorded",
  "destination.asset_disallowed": "recorded",
  "deposit_address.disabled": "recorded",
  "deposit.manually_attributed": "Beta",
  "outflow.classified": "Beta",
  "ledger.adjustment_created": "Beta",
  "reconciliation.run_started": "recorded",
  "exception.status_changed": "recorded",
  "indexer.replay_requested": "recorded",
  "indexer.stream_resumed": "recorded",
} as const satisfies Record<string, "recorded" | `P${number}-T${number}` | "P12" | "Beta">;

export type AuditAction = keyof typeof AUDIT_ACTIONS;

/** Every action name, for the API's `action` filter and response type. */
export const AUDIT_ACTION_NAMES = Object.keys(AUDIT_ACTIONS) as [AuditAction, ...AuditAction[]];

/**
 * What an entry can be about, and the public ID prefix its target is shown with. `null`: the
 * target has no public ID (a session, an operator's replay request or indexer stream), so the
 * API shows only its type. Writers must use one of these types (the API's AuditService is typed
 * with them), so no entry exposes a raw database ID.
 */
export const AUDIT_TARGET_TYPES = {
  api_key: "key",
  deposit_address: "addr",
  destination: "dst",
  exception: "exc",
  invitation: "inv",
  member: "mem",
  organization: "org",
  user: "usr",
  session: null,
  replay_request: null,
  indexer_stream: null,
  webhook_endpoint: "we",
  webhook_delivery: "wd",
  reconciliation_run: "rec",
} as const satisfies Record<string, IdPrefix | null>;

export type AuditTargetType = keyof typeof AUDIT_TARGET_TYPES;

export const AUDIT_TARGET_TYPE_NAMES = Object.keys(AUDIT_TARGET_TYPES) as [AuditTargetType, ...AuditTargetType[]];
