// Event decoder version 1: CAP-67 / CAP-84 token events (Protocol 23+, verified on Protocol 30).
//
// Never edit the behaviour of a released decoder version: stored events must re-decode exactly the
// same way during a replay (spec §5.5). A change in behaviour is a new version next to this one.
//
// Shapes accepted (CAP-67 "Unified Asset Events"; P0-T07..T10 fixtures):
//
//   transfer  ["transfer", from, to, sep11?]  data: i128 | { amount: i128, to_muxed_id?: u64|string|bytes }
//   mint      ["mint", to, sep11?]            data: i128 | { amount: i128, to_muxed_id?: u64|string|bytes }
//   burn      ["burn", from, sep11?]          data: i128
//   clawback  ["clawback", from, sep11?]      data: i128
//
// The sep11 topic is present on SAC events and absent on plain SEP-41 tokens, so 3 or 4 topics
// (transfer) and 2 or 3 (others) are both accepted. Addresses in topics must be base addresses:
// CAP-67 puts muxed information only in `to_muxed_id`, so a muxed address in a topic is an error.
//
// decodeEventV1 never throws. Anything unexpected is returned as an error and the event is kept as
// raw evidence; one bad event must never stop the stream.
import { Address, scValToBigInt, xdr } from "@stellar/stellar-sdk";
import type {
  DecodedTokenEvent,
  DecodeErrorReason,
  DecodeResult,
  RawChainEvent,
  Routing,
  TokenEventKind,
} from "./decoded-event.js";

export const DECODER_V1 = 1;

const EVENT_ID_PATTERN = /^([0-9]{19})-([0-9]{10})$/;
const TX_HASH_PATTERN = /^[0-9a-f]{64}$/;
const CONTRACT_PATTERN = /^C[A-Z2-7]{55}$/;
// RPC close times are ISO-8601 UTC, with optional fractional seconds (CAP-88 adds milliseconds).
const CLOSE_TIME_PATTERN = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,9})?Z$/;
// Bounds before decoding, so oversized input does no work. Real token events are far smaller.
const MAX_TOPICS = 4;
const MAX_XDR_LENGTH = 16_384;

const TOKEN_EVENT_KINDS: readonly TokenEventKind[] = ["transfer", "mint", "burn", "clawback"];
const ADDRESS_KINDS_ALLOWED_IN_TOPICS = new Set(["account", "contract", "claimableBalance", "liquidityPool"]);

class DecodeFailure extends Error {
  readonly reason: DecodeErrorReason;
  constructor(reason: DecodeErrorReason, detail: string) {
    super(detail);
    this.reason = reason;
  }
}

function fail(reason: DecodeErrorReason, detail: string): never {
  throw new DecodeFailure(reason, detail);
}

const utf8 = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

function toHex(bytes: Uint8Array): string {
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

function parseScVal(base64: unknown, what: string): xdr.ScVal {
  if (typeof base64 !== "string" || base64.length === 0 || base64.length > MAX_XDR_LENGTH) {
    fail("invalid_xdr", `${what} is missing or too long`);
  }
  try {
    return xdr.ScVal.fromXdr(base64, "base64");
  } catch {
    fail("invalid_xdr", `${what} is not valid base64 XDR`);
  }
}

/** The text of a symbol, or null when the value is not a symbol. */
function symbolOf(value: xdr.ScVal): string | null {
  if (value.type !== "scvSymbol") return null;
  try {
    return utf8.decode(value.sym.bytes);
  } catch {
    return null;
  }
}

function baseAddressOf(value: xdr.ScVal | undefined, what: string): string {
  if (value?.type !== "scvAddress") fail("unexpected_topics", `${what} topic is not an address`);
  const address = Address.fromScVal(value);
  if (!ADDRESS_KINDS_ALLOWED_IN_TOPICS.has(address.type)) {
    fail("unexpected_topics", `${what} topic is a ${address.type} address; topics carry base addresses only`);
  }
  return address.toString();
}

function sep11Of(value: xdr.ScVal | undefined): string | null {
  if (value === undefined) return null;
  if (value.type !== "scvString") fail("unexpected_topics", "asset topic is not a string");
  try {
    return utf8.decode(value.str.bytes);
  } catch {
    fail("unexpected_topics", "asset topic is not valid UTF-8");
  }
}

function amountOf(value: xdr.ScVal, what: string): bigint {
  if (value.type !== "scvI128") fail("unexpected_data", `${what} is ${value.type}, expected i128`);
  return scValToBigInt(value);
}

function routingOf(value: xdr.ScVal): Routing {
  switch (value.type) {
    case "scvU64":
      return { kind: "u64", value: value.u64 };
    case "scvString": {
      const bytes = value.str.bytes;
      // PostgreSQL text cannot hold a zero byte or invalid UTF-8, and the sender controls the memo:
      // such a memo is kept as bytes, so the deposit is still recorded (unmatched) instead of failing.
      try {
        const text = utf8.decode(bytes);
        if (!text.includes("\u0000")) return { kind: "text", value: text };
      } catch {
        // not UTF-8: fall through to bytes
      }
      return { kind: "bytes", hex: toHex(bytes) };
    }
    case "scvBytes":
      return { kind: "bytes", hex: toHex(value.bytes.value) };
    default:
      fail("unexpected_routing", `to_muxed_id is ${value.type}; CAP-67 defines u64, string or bytes`);
  }
}

/** Amount and routing from the data of a transfer or mint: an i128, or the CAP-67 map. */
function dataWithRouting(value: xdr.ScVal): { amount: bigint; routing: Routing } {
  if (value.type === "scvI128") return { amount: scValToBigInt(value), routing: { kind: "none" } };
  if (value.type !== "scvMap" || value.map === null) {
    fail("unexpected_data", `data is ${value.type}, expected i128 or map`);
  }
  let amount: bigint | undefined;
  let routing: Routing | undefined;
  for (const entry of value.map) {
    const key = symbolOf(entry.key);
    if (key === "amount" && amount === undefined) amount = amountOf(entry.val, "amount");
    else if (key === "to_muxed_id" && routing === undefined) routing = routingOf(entry.val);
    else fail("unexpected_data", `data map has an unexpected or repeated key${key === null ? "" : ` "${key}"`}`);
  }
  if (amount === undefined) fail("unexpected_data", "data map has no amount");
  return { amount, routing: routing ?? { kind: "none" } };
}

interface Envelope {
  eventId: string;
  eventIndex: number;
  ledger: number;
  ledgerClosedAt: string;
  txHash: string;
  operationIndex: number;
  contractId: string;
}

function envelopeOf(raw: RawChainEvent): Envelope {
  const match = typeof raw.eventId === "string" ? EVENT_ID_PATTERN.exec(raw.eventId) : null;
  if (match?.[1] === undefined || match[2] === undefined) fail("invalid_envelope", "event ID is malformed");
  if (!Number.isSafeInteger(raw.ledger) || raw.ledger < 1) fail("invalid_envelope", "ledger is not a positive integer");
  // The TOID starts with the ledger (TOID = ledger << 32 | tx << 12 | op), so the two must agree.
  if (BigInt(match[1]) >> 32n !== BigInt(raw.ledger)) fail("invalid_envelope", "event ID does not match the ledger");
  if (!Number.isSafeInteger(raw.operationIndex) || raw.operationIndex < 0) {
    fail("invalid_envelope", "operation index is not a non-negative integer");
  }
  if (typeof raw.txHash !== "string" || !TX_HASH_PATTERN.test(raw.txHash)) {
    fail("invalid_envelope", "transaction hash is malformed");
  }
  if (typeof raw.contractId !== "string" || !CONTRACT_PATTERN.test(raw.contractId)) {
    fail("invalid_envelope", "contract ID is not a C… address");
  }
  const closedAt =
    typeof raw.ledgerClosedAt === "string" && CLOSE_TIME_PATTERN.test(raw.ledgerClosedAt)
      ? new Date(raw.ledgerClosedAt)
      : null;
  // Date silently rolls impossible dates over (Feb 30 → Mar 2), so the parsed value must print back
  // to the same date and time.
  if (
    closedAt === null ||
    Number.isNaN(closedAt.getTime()) ||
    closedAt.toISOString().slice(0, 19) !== raw.ledgerClosedAt.slice(0, 19)
  ) {
    fail("invalid_envelope", "ledger close time is malformed");
  }
  return {
    eventId: raw.eventId,
    eventIndex: Number(match[2]), // at most 10 digits: exact as a number
    ledger: raw.ledger,
    ledgerClosedAt: closedAt.toISOString(),
    txHash: raw.txHash,
    operationIndex: raw.operationIndex,
    contractId: raw.contractId,
  };
}

function decode(raw: RawChainEvent): DecodeResult {
  if (raw.type !== "contract") return { status: "skip", reason: "not_contract_event" };
  const envelope = envelopeOf(raw);

  if (!Array.isArray(raw.topicsXdr) || raw.topicsXdr.length === 0) return { status: "skip", reason: "not_token_event" };
  // The name decides what the event is; the other topics are only parsed for token events.
  const name = symbolOf(parseScVal(raw.topicsXdr[0], "topic 0"));
  if (name === null) return { status: "skip", reason: "not_token_event" };
  const kind = TOKEN_EVENT_KINDS.find((k) => k === name);
  if (kind === undefined) return { status: "skip", reason: "other_event", detail: name.slice(0, 32) };
  if (raw.topicsXdr.length > MAX_TOPICS) fail("unexpected_topics", `${kind} has ${raw.topicsXdr.length} topics`);
  const topics = raw.topicsXdr.map((t, i) => parseScVal(t, `topic ${i}`));

  const value = parseScVal(raw.valueXdr, "value");
  let from: string | null = null;
  let to: string | null = null;
  let sep11Asset: string | null;
  let amount: bigint;
  let routing: Routing = { kind: "none" };

  switch (kind) {
    case "transfer": {
      if (topics.length !== 3 && topics.length !== 4) fail("unexpected_topics", `transfer has ${topics.length} topics`);
      from = baseAddressOf(topics[1], "from");
      to = baseAddressOf(topics[2], "to");
      sep11Asset = sep11Of(topics[3]);
      ({ amount, routing } = dataWithRouting(value));
      break;
    }
    case "mint": {
      if (topics.length !== 2 && topics.length !== 3) fail("unexpected_topics", `mint has ${topics.length} topics`);
      to = baseAddressOf(topics[1], "to");
      sep11Asset = sep11Of(topics[2]);
      ({ amount, routing } = dataWithRouting(value));
      break;
    }
    case "burn":
    case "clawback": {
      if (topics.length !== 2 && topics.length !== 3) fail("unexpected_topics", `${kind} has ${topics.length} topics`);
      from = baseAddressOf(topics[1], "from");
      sep11Asset = sep11Of(topics[2]);
      amount = amountOf(value, "data");
      break;
    }
  }

  if (amount < 0n) fail("negative_amount", "amount is negative");
  if (amount === 0n) return { status: "skip", reason: "zero_amount" };

  const event: DecodedTokenEvent = {
    decoderVersion: DECODER_V1,
    kind,
    ...envelope,
    from,
    to,
    amount,
    routing,
    sep11Asset,
  };
  return { status: "ok", event };
}

/** Decodes one stored event with decoder version 1. Never throws. */
export function decodeEventV1(raw: RawChainEvent): DecodeResult {
  try {
    return decode(raw);
  } catch (error) {
    if (error instanceof DecodeFailure) return { status: "error", reason: error.reason, detail: error.message };
    const name = error instanceof Error ? error.name : typeof error;
    return { status: "error", reason: "decoder_failure", detail: `unexpected ${name} while decoding` };
  }
}
