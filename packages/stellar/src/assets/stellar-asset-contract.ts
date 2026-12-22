// Stellar Asset Contract (SAC) IDs and asset verification (stellar-integration.md §4.2).
//
// Every classic Stellar asset (XLM, or CODE:ISSUER) has exactly one official token contract, the
// SAC. Its contract ID is not chosen by anyone: it is a hash of the network passphrase and the
// asset, so anyone can compute it. That is our fake-token defence. Any contract can emit an event
// that looks like "100 USDC arrived for customer 42", so we only accept a token contract when its
// ID equals the ID we compute ourselves from (code, issuer, network). A contract ID typed in by a
// user is never trusted without that check.
//
//   contract ID = strkey C( sha256( XDR HashIdPreimage::ContractId {
//                   networkID: sha256(passphrase), preimage: FromAsset(asset) } ) )
//
// The SDK computes this (`Asset#contractId`); the tests check it against real testnet contracts and
// an independent re-implementation of the hash.
import { DomainError, err, ok, type Result } from "@centrava/core";
import { Address, Asset, Contract, type rpc } from "@stellar/stellar-sdk";
import { addressKind } from "../strkey/muxed-address.js";

/** A classic asset: native XLM, or a credit asset `CODE:ISSUER`. Same names as `asset_kind`. */
export type ClassicAsset =
  { readonly kind: "sac_native" } | { readonly kind: "sac_classic"; readonly code: string; readonly issuer: string };

/** Asset codes are 1–12 letters or digits, and case-sensitive: `usdc` is a different asset. */
const ASSET_CODE_PATTERN = /^[A-Za-z0-9]{1,12}$/;

// Longest SEP-11 string: 12-character code + ":" + 56-character issuer.
const MAX_SEP11_LENGTH = 69;

function invalidAsset(reason: string, message: string, field = "asset"): DomainError {
  return new DomainError("validation_failed", message, { details: { field, reason } });
}

/** Native XLM. */
export function nativeAsset(): ClassicAsset {
  return { kind: "sac_native" };
}

/**
 * A credit asset. The code is kept exactly as given (no case change) and the issuer must be a valid
 * account address (G…). Errors never repeat the input.
 */
export function classicAsset(code: string, issuer: string): ClassicAsset {
  if (typeof code !== "string" || !ASSET_CODE_PATTERN.test(code)) {
    throw invalidAsset("invalid_code", "asset code must be 1 to 12 letters or digits", "code");
  }
  if (addressKind(issuer) !== "account") {
    throw invalidAsset("invalid_issuer", "asset issuer must be an account address (G…)", "issuer");
  }
  return { kind: "sac_classic", code, issuer };
}

/**
 * True for a credit asset whose code reads as "XLM" (any case). Anyone can issue such an asset; it
 * is not the real XLM and has a different SAC ID, but it looks the same in a list. The catalogue
 * refuses these so a person can never pick one by mistake.
 */
export function isNativeLookalike(asset: ClassicAsset): boolean {
  return asset.kind === "sac_classic" && asset.code.toUpperCase() === "XLM";
}

/**
 * Parses a SEP-11 asset string: `native`, or `CODE:ISSUER`. SAC events carry this string as their
 * last topic. Strict: exact text only, no trimming or case change.
 */
export function parseSep11Asset(text: string): ClassicAsset {
  if (typeof text !== "string" || text.length > MAX_SEP11_LENGTH) {
    throw invalidAsset("malformed", "asset must be `native` or CODE:ISSUER");
  }
  if (text === "native") return nativeAsset();
  const parts = text.split(":");
  if (parts.length !== 2 || parts[0] === undefined || parts[1] === undefined) {
    throw invalidAsset("malformed", "asset must be `native` or CODE:ISSUER");
  }
  return classicAsset(parts[0], parts[1]);
}

/** The SEP-11 string of an asset: `native` or `CODE:ISSUER`. */
export function sep11String(asset: ClassicAsset): string {
  return asset.kind === "sac_native" ? "native" : `${asset.code}:${asset.issuer}`;
}

function toSdkAsset(asset: ClassicAsset): Asset {
  // Never `new Asset("XLM")` for native: the SDK treats a missing issuer plus code "xlm" (any case)
  // as native, so native is only ever built with Asset.native(), and a credit asset always has its
  // issuer, even when its code is "XLM".
  if (asset.kind === "sac_native") return Asset.native();
  const checked = classicAsset(asset.code, asset.issuer);
  if (checked.kind !== "sac_classic") throw new DomainError("invariant_violation", "unexpected asset kind");
  return new Asset(checked.code, checked.issuer);
}

/**
 * The SAC contract ID (C…) of `asset` on the network with this passphrase. Pure: no network call,
 * and the contract does not have to be deployed yet.
 */
export function deriveSacContractId(asset: ClassicAsset, networkPassphrase: string): string {
  if (typeof networkPassphrase !== "string" || networkPassphrase.length === 0) {
    throw invalidAsset("invalid_passphrase", "network passphrase is required", "networkPassphrase");
  }
  const contractId = toSdkAsset(asset).contractId(networkPassphrase);
  if (addressKind(contractId) !== "contract") {
    throw new DomainError("invariant_violation", "derived SAC ID is not a contract address");
  }
  return contractId;
}

/** Why a contract ID was not accepted as an asset's SAC. */
export interface SacMismatch {
  readonly reason: "contract_id_mismatch";
  /** The ID the asset's SAC actually has on this network (public, safe to show). */
  readonly expectedContractId: string;
}

/**
 * Checks that `contractId` is the official SAC of `asset` on this network. Only a match may be
 * stored with `assets.verified = true` and allow-listed for deposits. Throws only on malformed
 * input (a contract ID that is not a C… address).
 */
export function verifySacContractId(
  asset: ClassicAsset,
  contractId: string,
  networkPassphrase: string,
): Result<string, SacMismatch> {
  if (addressKind(contractId) !== "contract") {
    throw invalidAsset("invalid_contract_id", "contract ID must be a contract address (C…)", "contractId");
  }
  const expectedContractId = deriveSacContractId(asset, networkPassphrase);
  return expectedContractId === contractId
    ? ok(contractId)
    : err({ reason: "contract_id_mismatch", expectedContractId });
}

/** The part of the SDK RPC client this module uses (a fake in tests). */
export type LedgerEntriesClient = Pick<rpc.Server, "getLedgerEntries">;

/**
 * What is deployed at a contract ID right now:
 * - `stellar_asset`: a Stellar Asset Contract
 * - `wasm` / `external_ref`: some other contract (custom code), never a SAC
 * - `not_found`: nothing deployed (a SAC ID can be derived before anyone deploys it)
 */
export type ContractExecutableKind = "stellar_asset" | "wasm" | "external_ref" | "not_found";

/** What runs at a contract ID; `wasmHash` (lowercase hex) is set only for `wasm`. */
export interface ContractExecutable {
  readonly kind: ContractExecutableKind;
  readonly wasmHash: string | null;
}

/**
 * Reads the contract instance at `contractId`: what kind of code runs there and, for custom
 * contracts, the hash of its Wasm (to check a deployment is exactly the published build). Network
 * errors are passed on unchanged.
 */
export async function contractExecutable(client: LedgerEntriesClient, contractId: string): Promise<ContractExecutable> {
  if (addressKind(contractId) !== "contract") {
    throw invalidAsset("invalid_contract_id", "contract ID must be a contract address (C…)", "contractId");
  }
  const { entries } = await client.getLedgerEntries(new Contract(contractId).getFootprint());
  const entry = entries[0];
  if (entry === undefined) return { kind: "not_found", wasmHash: null };
  if (entries.length !== 1 || entry.val.type !== "contractData") {
    throw new DomainError("invariant_violation", "RPC returned an unexpected ledger entry for a contract instance");
  }
  // A misbehaving or wrong RPC must not make another contract's code count for this ID.
  if (Address.fromScAddress(entry.val.value.contract).toString() !== contractId) {
    throw new DomainError("invariant_violation", "RPC returned the instance of a different contract");
  }
  const instance = entry.val.value.val;
  if (instance.type !== "scvContractInstance") {
    throw new DomainError("invariant_violation", "RPC returned contract data that is not a contract instance");
  }
  const executable = instance.value.executable;
  switch (executable.type) {
    case "contractExecutableStellarAsset":
      return { kind: "stellar_asset", wasmHash: null };
    case "contractExecutableWasm":
      return {
        kind: "wasm",
        wasmHash: Array.from(executable.wasmHash.toBytes(), (b) => b.toString(16).padStart(2, "0")).join(""),
      };
    case "contractExecutableExternalRef":
      return { kind: "external_ref", wasmHash: null };
  }
}

/**
 * What kind of code runs at `contractId`. A SAC that is `not_found` cannot receive payments until
 * someone deploys it (anyone can, for any asset).
 */
export async function contractExecutableKind(
  client: LedgerEntriesClient,
  contractId: string,
): Promise<ContractExecutableKind> {
  return (await contractExecutable(client, contractId)).kind;
}
