// The API key format (security-architecture.md §1.2):
//
//   ck_test_AbCd1234_<43-character secret><6-character checksum>
//   └─┬──┘ └──┬───┘  └──────────┬────────┘└──────┬──────────┘
//   type +   public ID      32 random bytes     CRC32 of everything before it
//   environment              (base62)            (base62)
//
// The prefix (`ck_test_AbCd1234`) finds the key's row; only HMAC-SHA256(pepper, full key) is stored.
// The checksum lets us (and secret scanners) reject mistyped or made-up keys without a database
// lookup. Keys are 256-bit random values, so a fast keyed hash is enough (no bcrypt needed).
import { createHmac, randomInt, timingSafeEqual } from "node:crypto";
import { crc32 } from "node:zlib";

export type KeyEnvironment = "testnet" | "mainnet";

const BASE62 = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz";
const SECRET_LENGTH = 43; // 43 random base62 characters ≈ 256 bits
const CHECKSUM_LENGTH = 6; // 62^6 > 2^32
const PUBLIC_ID_LENGTH = 8;
const KEY_PATTERN = /^(ck_(test|live)_[0-9A-Za-z]{8})_([0-9A-Za-z]{43})([0-9A-Za-z]{6})$/;

function base62(value: bigint, length: number): string {
  let out = "";
  let rest = value;
  for (let i = 0; i < length; i++) {
    out = BASE62[Number(rest % 62n)] + out;
    rest /= 62n;
  }
  if (rest !== 0n) throw new Error("value does not fit in the requested length");
  return out;
}

/** Each character drawn uniformly from the CSPRNG (`randomInt` has no modulo bias). */
function randomBase62(length: number): string {
  return Array.from({ length }, () => BASE62[randomInt(62)]).join("");
}

function checksum(body: string): string {
  return base62(BigInt(crc32(body)), CHECKSUM_LENGTH);
}

export interface ParsedApiKey {
  /** The whole key, as sent. */
  readonly key: string;
  /** `ck_test_AbCd1234`: unique, stored in clear, used to find the key. */
  readonly prefix: string;
  readonly environment: KeyEnvironment;
}

/** Undefined when `value` is not a well-formed key with a correct checksum. */
export function parseApiKey(value: string): ParsedApiKey | undefined {
  const match = KEY_PATTERN.exec(value);
  if (match === null) return undefined;
  const [, prefix, type, secret, sum] = match as unknown as [string, string, "test" | "live", string, string];
  if (checksum(`${prefix}_${secret}`) !== sum) return undefined;
  return { key: value, prefix, environment: type === "live" ? "mainnet" : "testnet" };
}

export interface GeneratedApiKey extends ParsedApiKey {
  /** The last 4 characters, shown in lists so people can tell keys apart. */
  readonly last4: string;
}

/** A new random key. The full key is shown to its creator once and never stored. */
export function generateApiKey(environment: KeyEnvironment): GeneratedApiKey {
  const prefix = `ck_${environment === "mainnet" ? "live" : "test"}_${randomBase62(PUBLIC_ID_LENGTH)}`;
  const key = assembleApiKey(prefix, randomBase62(SECRET_LENGTH));
  return { key, prefix, environment, last4: key.slice(-4) };
}

/** `prefix_secret` plus its checksum. */
export function assembleApiKey(prefix: string, secret: string): string {
  return `${prefix}_${secret}${checksum(`${prefix}_${secret}`)}`;
}

/** HMAC-SHA256(pepper, key): what `api_keys.secret_hash` stores. */
export function hashApiKey(key: string, pepper: string): Buffer {
  return createHmac("sha256", pepper).update(key, "utf8").digest();
}

/** Constant-time comparison of a computed hash with the stored one. */
export function hashesMatch(computed: Buffer, stored: Uint8Array): boolean {
  return computed.length === stored.length && timingSafeEqual(computed, stored);
}
