import { pgEnum } from "drizzle-orm/pg-core";

/**
 * Tenant environment. Every tenant-owned row carries one, and row-level security keeps the two
 * apart: testnet data is never visible in a mainnet session (data-model.md §1).
 */
export const environment = pgEnum("environment", ["testnet", "mainnet"]);

/**
 * The blockchain network a row belongs to, spelled as in the API ("network": "stellar:testnet").
 * `stellar:local` is the private development and CI network; it belongs to the testnet environment.
 */
export const network = pgEnum("network", ["stellar:local", "stellar:testnet", "stellar:mainnet"]);

export const assetKind = pgEnum("asset_kind", ["sac_native", "sac_classic", "sep41"]);

export const destinationKind = pgEnum("destination_kind", ["vault_contract", "stellar_account"]);

/** `allocation_paused` stops new deposit addresses; the destination is still watched (FR-DST-4). */
export const destinationStatus = pgEnum("destination_status", ["active", "allocation_paused", "archived"]);

export const customerStatus = pgEnum("customer_status", ["active", "archived"]);

/** How a payment names the customer (ADR-0004): W address, M address, or G address + memo ID. */
export const routingStrategy = pgEnum("routing_strategy", [
  "stellar.muxed_contract",
  "stellar.muxed_account",
  "stellar.memo_id",
]);

export const depositAddressStatus = pgEnum("deposit_address_status", ["active", "disabled"]);

/** Where a stream reads from: RPC `getEvents` (MVP) or full ledger metadata (backfill, Beta). */
export const streamSource = pgEnum("stream_source", ["rpc_events", "ledger_meta"]);

/** `halted_*` streams wait for an operator: the indexer never skips ledgers by itself (FR-IDX-5). */
export const streamStatus = pgEnum("stream_status", [
  "running",
  "halted_gap",
  "halted_reset",
  "halted_error",
  "paused",
]);

export const chainEventType = pgEnum("chain_event_type", ["contract", "system"]);

/** A destination a stream watches: still to be caught up from its first ledger, or caught up. */
export const streamWatchStatus = pgEnum("stream_watch_status", ["catching_up", "watching"]);

export const chainEventStatus = pgEnum("chain_event_status", ["pending", "processed", "ignored", "failed"]);

export const replayStatus = pgEnum("replay_status", ["pending", "running", "completed", "failed"]);

/** The type of routing information a payment carried (CAP-67 `to_muxed_id`). */
export const routingKind = pgEnum("routing_kind", ["u64", "text", "bytes", "none"]);

// A deposit has several independent states instead of one overloaded status
// (indexer-and-processing.md §4.2).
export const chainStatus = pgEnum("chain_status", ["observed", "confirmed"]);
export const attributionStatus = pgEnum("attribution_status", ["attributed", "unmatched", "manually_attributed"]);
export const unmatchedReason = pgEnum("unmatched_reason", [
  "no_routing_id",
  "unknown_routing_id",
  "address_disabled",
  "unsupported_memo_type",
]);
export const postingStatus = pgEnum("posting_status", ["posted", "failed"]);
export const reconciliationStatus = pgEnum("reconciliation_status", ["unreconciled", "reconciled", "discrepancy"]);

/** How tokens left a destination: sent on, burned by the holder, or clawed back by the issuer. */
export const outflowKind = pgEnum("outflow_kind", ["transfer", "burn", "clawback"]);

export const outflowClassification = pgEnum("outflow_classification", [
  "unclassified",
  "customer_withdrawal",
  "treasury",
  "refund",
]);

export const ledgerAccountType = pgEnum("ledger_account_type", [
  "vault_holdings",
  "customer_liability",
  "suspense",
  "unclassified_outflow",
  "treasury_out",
  "adjustments",
]);

export const normalBalance = pgEnum("normal_balance", ["debit", "credit"]);

/** The journal entry catalogue (ledger-and-reconciliation.md §3). */
export const journalEntryType = pgEnum("journal_entry_type", [
  "deposit_credit",
  "deposit_suspense",
  "outflow_detected",
  "internal_transfer",
  "manual_attribution",
  "outflow_classification",
  "outflow_classification_treasury",
  "reversal",
]);

export const actorType = pgEnum("actor_type", ["system", "user", "api_key"]);

export const exceptionType = pgEnum("exception_type", [
  "unmatched_deposit",
  "unsupported_asset",
  "decode_failed",
  "indexer_gap",
  "indexer_reset",
  "reconciliation_discrepancy",
  "posting_failed",
  "webhook_dead_letter",
  "replay_divergence",
  "clawback",
  // A webhook endpoint answered 410 Gone and was disabled automatically (P6-T05).
  "webhook_endpoint_disabled",
]);
export const exceptionSeverity = pgEnum("exception_severity", ["info", "warning", "critical"]);
export const exceptionStatus = pgEnum("exception_status", ["open", "investigating", "resolved", "dismissed"]);
export const exceptionAction = pgEnum("exception_action", ["opened", "commented", "status_changed", "linked"]);

export const reconciliationRunStatus = pgEnum("reconciliation_run_status", [
  "running",
  "matched",
  "discrepancy",
  "incomplete",
  "failed",
]);
export const reconciliationItemStatus = pgEnum("reconciliation_item_status", ["matched", "discrepancy"]);

/** `archived` is what `DELETE /v1/webhook-endpoints/{id}` sets: the delivery log stays. */
export const webhookEndpointStatus = pgEnum("webhook_endpoint_status", [
  "enabled",
  "disabled",
  "auto_disabled",
  "archived",
]);
/** `failed`: a 4xx answer that is not retried automatically, but can be retried by hand. */
export const webhookDeliveryStatus = pgEnum("webhook_delivery_status", [
  "pending",
  "succeeded",
  "failed_retrying",
  "failed",
  "dead",
]);

export const idempotencyStatus = pgEnum("idempotency_status", ["in_progress", "completed"]);
