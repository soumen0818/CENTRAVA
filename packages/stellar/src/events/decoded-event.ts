// Types shared by every event decoder version (stellar-integration.md §4.1).

/**
 * One token event as Centrava stores it in `chain_events` (and as the RPC returns it in raw form):
 * topics and value stay base64 XDR, so a replay decodes exactly the same bytes years later.
 */
export interface RawChainEvent {
  /** RPC event ID: `<19-digit TOID>-<10-digit event index>`. */
  readonly eventId: string;
  /** "contract" for token events; "system" events are never deposits. */
  readonly type: string;
  readonly ledger: number;
  /** ISO-8601 close time of the ledger. */
  readonly ledgerClosedAt: string;
  readonly txHash: string;
  readonly operationIndex: number;
  /** The contract that emitted the event. Not trusted: the allow-list decides (§4.2). */
  readonly contractId: string;
  readonly topicsXdr: readonly string[];
  readonly valueXdr: string;
}

/**
 * What a payment carried to say who it is for (CAP-67 `to_muxed_id`):
 * - `u64`: a W or M address ID, or a MEMO_ID (the only kind that can match a customer)
 * - `text`: a MEMO_TEXT that is valid UTF-8 without zero bytes
 * - `bytes`: a MEMO_HASH or MEMO_RETURN (indistinguishable on-chain), or a MEMO_TEXT that is not
 *   clean UTF-8; as lowercase hex
 * - `none`: nothing
 */
export type Routing =
  | { readonly kind: "u64"; readonly value: bigint }
  | { readonly kind: "text"; readonly value: string }
  | { readonly kind: "bytes"; readonly hex: string }
  | { readonly kind: "none" };

export type TokenEventKind = "transfer" | "mint" | "burn" | "clawback";

/** A token movement, decoded. Amounts are always positive: the direction comes from `kind`/addresses. */
export interface DecodedTokenEvent {
  readonly decoderVersion: number;
  readonly kind: TokenEventKind;
  readonly eventId: string;
  readonly ledger: number;
  /** Normalised to ISO-8601 UTC with milliseconds. */
  readonly ledgerClosedAt: string;
  readonly txHash: string;
  readonly operationIndex: number;
  /** The event's position within its operation, from the event ID suffix. */
  readonly eventIndex: number;
  /** The emitting contract (C…). Deposits require it to be an allow-listed, verified SAC. */
  readonly contractId: string;
  /** Sender's base address; null for `mint` (the issuer creates the tokens). */
  readonly from: string | null;
  /** Receiver's base address; null for `burn` and `clawback`. */
  readonly to: string | null;
  /** i128 raw units, ≥ 1. */
  readonly amount: bigint;
  /** Always `none` for `burn` and `clawback`. */
  readonly routing: Routing;
  /** SEP-11 asset string from the last topic (`native` or `CODE:ISSUER`); null when absent. */
  readonly sep11Asset: string | null;
}

/** Events that are fine but are not token movements we record. */
export type SkipReason =
  | "not_contract_event" // a system event
  | "not_token_event" // first topic is not a symbol
  | "other_event" // a symbol we do not record (approve, set_admin, set_authorized, fee, …)
  | "zero_amount"; // a valid movement of 0 units: nothing to record

/** Events that should be token movements but have a shape we do not understand. Never guessed. */
export type DecodeErrorReason =
  | "invalid_envelope" // event ID, ledger, hash, time, indexes or contract ID malformed
  | "invalid_xdr" // a topic or the value is not valid base64 XDR
  | "unexpected_topics" // wrong number or types of topics for the event name
  | "unexpected_data" // value is not the i128 or map the event name requires
  | "negative_amount"
  | "unexpected_routing" // to_muxed_id of a type CAP-67 does not define
  | "decoder_failure"; // anything else: a bug, reported instead of thrown

export type DecodeResult =
  | { readonly status: "ok"; readonly event: DecodedTokenEvent }
  | { readonly status: "skip"; readonly reason: SkipReason; readonly detail?: string }
  | { readonly status: "error"; readonly reason: DecodeErrorReason; readonly detail: string };
