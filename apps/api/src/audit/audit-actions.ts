// Every action that must leave an audit entry (security-architecture.md §4). The value says whether
// the API records it today, or which task brings the feature (and then its audit entry, with a
// test). A test keeps this list and the table in §4 identical.
export const AUDIT_ACTIONS = {
  "auth.sign_in.failed": "Beta",
  "auth.two_factor.enabled": "recorded",
  "auth.two_factor.disabled": "recorded",
  "session.revoked": "recorded",
  "member.invited": "P5-T12",
  "member.removed": "P5-T12",
  "member.role_changed": "P5-T12",
  "org.settings_changed": "P5-T12",
  "org.mainnet_enabled": "P5-T08",
  "api_key.created": "recorded",
  "api_key.revoked": "recorded",
  "webhook_endpoint.created": "P6-T01",
  "webhook_endpoint.updated": "P6-T01",
  "webhook_endpoint.deleted": "P6-T01",
  "webhook_endpoint.secret_rotated": "P6-T01",
  "webhook_delivery.manual_retry": "P6-T06",
  "destination.created": "P5-T08",
  "destination.updated": "P5-T08",
  "destination.archived": "P5-T08",
  "destination.asset_allowed": "P5-T08",
  "destination.asset_disallowed": "P5-T08",
  "deposit_address.disabled": "P5-T09",
  "deposit.manually_attributed": "Beta",
  "outflow.classified": "Beta",
  "ledger.adjustment_created": "Beta",
  "reconciliation.run_started": "P8-T03",
  "exception.status_changed": "P5-T11",
  "indexer.replay_requested": "P5-T11",
  "indexer.stream_resumed": "P5-T11",
} as const satisfies Record<string, "recorded" | `P${number}-T${number}` | "Beta">;

export type AuditAction = keyof typeof AUDIT_ACTIONS;
