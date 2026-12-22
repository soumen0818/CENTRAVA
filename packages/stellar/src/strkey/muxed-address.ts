// Stellar address codec (strkeys, SEP-23) for the address types Centrava routes deposits with:
//
//   G… account            C… contract
//   M… muxed account      W… muxed contract (CAP-84)
//
// A muxed address is a base address plus a 64-bit ID, written as one string. Centrava gives each
// customer their own muxed address on a shared destination; the ID is the routing ID that the
// network later reports back as `to_muxed_id` in token events.
//
// These are thin wrappers over @stellar/stellar-sdk (exact pin, see docs/architecture/
// stellar-integration.md §3.2) with three extra guarantees:
// - IDs are `bigint` only. A JS `number` loses precision above 2^53, which would send a
//   customer's money to someone else's ID; a non-bigint ID is refused at runtime too.
// - Every input is checked against the exact address type expected, and the result of every
//   encode is decoded again and compared before it is returned, so an SDK regression can never
//   hand out a wrong address.
// - Errors never repeat the input. People paste secret seeds (S…, same shape as G…) into address
//   fields by mistake; that text must not reach logs or API responses.
import { DomainError } from "@centrava/core";
import {
  encodeMuxedAccountToAddress,
  encodeMuxedContractAddress,
  extractBaseAddress,
  StrKey,
  encodeMuxedAccount as sdkEncodeMuxedAccount,
} from "@stellar/stellar-sdk";

/** Largest unsigned 64-bit value: the top of the muxed ID range (`u64` in XDR). */
export const U64_MAX = 2n ** 64n - 1n;

/** The four address types that can receive a deposit or be a base for one. */
export type AddressKind = "account" | "muxed_account" | "contract" | "muxed_contract";

/** An address split into its parts. `id` is set only for muxed addresses (M… and W…). */
export type ParsedAddress =
  | { readonly kind: "account"; readonly base: string; readonly id: null }
  | { readonly kind: "contract"; readonly base: string; readonly id: null }
  | { readonly kind: "muxed_account"; readonly base: string; readonly id: bigint }
  | { readonly kind: "muxed_contract"; readonly base: string; readonly id: bigint };

/**
 * Why an address or ID was refused, in `DomainError.details.reason`:
 * - `malformed`: not a valid strkey of any of the four kinds (bad checksum, length, version byte,
 *   characters, padding or trailing bits), or an ID string that is not canonical decimal
 * - `wrong_kind`: a valid address, but not the kind this call needs (a G… where a C… is needed)
 * - `id_not_bigint` / `id_out_of_range`: the routing ID is not a `bigint` in [0, 2^64−1]
 */
export type AddressErrorReason = "malformed" | "wrong_kind" | "id_not_bigint" | "id_out_of_range";

const KIND_LABEL: Readonly<Record<AddressKind, string>> = {
  account: "an account address (G…)",
  muxed_account: "a muxed account address (M…)",
  contract: "a contract address (C…)",
  muxed_contract: "a muxed contract address (W…)",
};

// The longest strkey is a signed payload (P…, at most 165 characters). Anything longer is refused
// before the SDK spends work on it.
const MAX_STRKEY_LENGTH = 165;

function addressError(reason: AddressErrorReason, message: string, field: string, expected?: AddressKind): DomainError {
  return new DomainError("validation_failed", message, {
    details: { field, reason, ...(expected === undefined ? {} : { expected: KIND_LABEL[expected] }) },
  });
}

/**
 * Which of the four kinds `address` is, or `null` when it is none of them: not a strkey, a
 * malformed one, or another strkey type (secret seed, hash, signed payload, pool, balance).
 * Strict: no trimming and no case folding, so the text we store is exactly the text we show.
 */
export function addressKind(address: string): AddressKind | null {
  if (typeof address !== "string" || address.length > MAX_STRKEY_LENGTH) return null;
  switch (address[0]) {
    case "G":
      return StrKey.isValidEd25519PublicKey(address) ? "account" : null;
    case "M":
      return StrKey.isValidMed25519PublicKey(address) ? "muxed_account" : null;
    case "C":
      return StrKey.isValidContract(address) ? "contract" : null;
    case "W":
      return StrKey.isValidMuxedContract(address) ? "muxed_contract" : null;
    default:
      return null;
  }
}

function requireKind(address: string, expected: AddressKind, field: string): void {
  const kind = addressKind(address);
  if (kind === expected) return;
  throw kind === null
    ? addressError("malformed", `${field} is not a valid Stellar address`, field, expected)
    : addressError("wrong_kind", `${field} must be ${KIND_LABEL[expected]}`, field, expected);
}

/** Throws unless `id` is a `bigint` in the u64 range [0, 2^64−1]. */
export function assertU64(id: bigint, field = "id"): void {
  if (typeof id !== "bigint") {
    throw addressError("id_not_bigint", `${field} must be a bigint (never a JS number)`, field);
  }
  if (id < 0n || id > U64_MAX) {
    throw addressError("id_out_of_range", `${field} must be between 0 and 2^64-1`, field);
  }
}

// Longest canonical u64 is 20 digits; checked before BigInt() so huge input does no work.
const U64_PATTERN = /^(0|[1-9][0-9]{0,19})$/;

/**
 * Parses a u64 from its canonical decimal string (how routing IDs travel in JSON and at SDK
 * boundaries): digits only, no sign, no leading zeros, no spaces.
 */
export function parseU64(text: string, field = "id"): bigint {
  if (typeof text !== "string" || !U64_PATTERN.test(text)) {
    throw addressError("malformed", `${field} must be a whole number between 0 and 2^64-1`, field);
  }
  const value = BigInt(text);
  assertU64(value, field);
  return value;
}

function readU64(raw: Uint8Array): bigint {
  // Muxed payloads are 32 key bytes followed by the ID as 8 bytes, big-endian (SEP-23, CAP-84).
  return new DataView(raw.buffer, raw.byteOffset, raw.byteLength).getBigUint64(32, false);
}

function decodeMuxedPayload(raw: Uint8Array, kind: "muxed_account" | "muxed_contract"): Uint8Array {
  if (raw.length !== 40) {
    throw new DomainError("invariant_violation", `decoded ${KIND_LABEL[kind]} payload is not 40 bytes`);
  }
  return raw;
}

/** Encodes the W… address for `contractId` (C…) and routing ID `id`. */
export function encodeMuxedContract(contractId: string, id: bigint): string {
  requireKind(contractId, "contract", "contractId");
  assertU64(id);
  const address = encodeMuxedContractAddress(contractId, id.toString());
  const back = decodeMuxedContract(address);
  if (back.contractId !== contractId || back.id !== id) {
    throw new DomainError("invariant_violation", "muxed contract address did not decode to its inputs");
  }
  return address;
}

/** Splits a W… address into its contract (C…) and routing ID. */
export function decodeMuxedContract(address: string): { contractId: string; id: bigint } {
  requireKind(address, "muxed_contract", "address");
  const raw = decodeMuxedPayload(StrKey.decodeMuxedContract(address), "muxed_contract");
  return { contractId: StrKey.encodeContract(raw.subarray(0, 32)), id: readU64(raw) };
}

/** Encodes the M… address for `accountId` (G…) and routing ID `id`. */
export function encodeMuxedAccount(accountId: string, id: bigint): string {
  requireKind(accountId, "account", "accountId");
  assertU64(id);
  const address = encodeMuxedAccountToAddress(sdkEncodeMuxedAccount(accountId, id.toString()));
  const back = decodeMuxedAccount(address);
  if (back.accountId !== accountId || back.id !== id) {
    throw new DomainError("invariant_violation", "muxed account address did not decode to its inputs");
  }
  return address;
}

/** Splits an M… address into its account (G…) and routing ID. */
export function decodeMuxedAccount(address: string): { accountId: string; id: bigint } {
  requireKind(address, "muxed_account", "address");
  const raw = decodeMuxedPayload(StrKey.decodeMed25519PublicKey(address), "muxed_account");
  return { accountId: StrKey.encodeEd25519PublicKey(raw.subarray(0, 32)), id: readU64(raw) };
}

/**
 * Splits any of the four kinds into kind, base address and ID. The base is the address itself for
 * G… and C…, the G… inside an M…, and the C… inside a W…: the form token events use in their
 * `to` topic, and so the form destinations are stored and matched in.
 */
export function parseAddress(address: string, field = "address"): ParsedAddress {
  const kind = addressKind(address);
  switch (kind) {
    case "account":
    case "contract":
      return { kind, base: address, id: null };
    case "muxed_account": {
      const { accountId, id } = decodeMuxedAccount(address);
      return { kind, base: accountId, id };
    }
    case "muxed_contract": {
      const { contractId, id } = decodeMuxedContract(address);
      return { kind, base: contractId, id };
    }
    case null:
      throw addressError("malformed", `${field} is not a valid Stellar address`, field);
  }
}

/** The base address (G… or C…) of any of the four kinds; G… and C… come back unchanged. */
export function baseAddress(address: string): string {
  const { base } = parseAddress(address);
  // Cross-check against the SDK's own extraction: the two must never disagree.
  if (extractBaseAddress(address) !== base) {
    throw new DomainError("invariant_violation", "base address differs from the SDK's extraction");
  }
  return base;
}
