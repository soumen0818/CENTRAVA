// Every action that must leave an audit entry (security-architecture.md §4). The value says whether
// the API records it today, or which task brings the feature (and then its audit entry, with a
// test). Mainnet is enabled per organization only after the mainnet gate (P12). A test keeps this list and the table in §4 identical.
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
  "webhook_endpoint.created": "P6-T01",
  "webhook_endpoint.updated": "P6-T01",
  "webhook_endpoint.deleted": "P6-T01",
  "webhook_endpoint.secret_rotated": "P6-T01",
  "webhook_delivery.manual_retry": "P6-T06",
  "destination.created": "recorded",
  "destination.updated": "recorded",
  "destination.archived": "recorded",
  "destination.asset_allowed": "recorded",
  "destination.asset_disallowed": "recorded",
  "deposit_address.disabled": "recorded",
  "deposit.manually_attributed": "Beta",
  "outflow.classified": "Beta",
  "ledger.adjustment_created": "Beta",
  "reconciliation.run_started": "P8-T03",
  "exception.status_changed": "recorded",
  "indexer.replay_requested": "recorded",
  "indexer.stream_resumed": "recorded",
} as const satisfies Record<string, "recorded" | `P${number}-T${number}` | "P12" | "Beta">;

export type AuditAction = keyof typeof AUDIT_ACTIONS;
