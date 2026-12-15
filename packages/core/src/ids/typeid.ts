// TypeID encoding, implemented from the TypeID specification v0.3.0
// (https://github.com/jetify-com/typeid/blob/main/spec/README.md) and tested against its official
// test vectors (test/fixtures/typeid-spec). A TypeID is `<prefix>_<suffix>`: the prefix names the
// kind of object, the suffix is a 128-bit UUID in a 26-character base32 form.
import { DomainError } from "../errors/domain-error.js";

/** Crockford's base32 alphabet, lower-case only (spec: "the alphabet encoding is strict"). */
const ALPHABET = "0123456789abcdefghjkmnpqrstvwxyz";
const PREFIX_PATTERN = /^([a-z]([a-z_]{0,61}[a-z])?)?$/;
// 26 characters; the first is at most `7` because 26 × 5 = 130 bits carry only 128 bits of data.
const SUFFIX_PATTERN = /^[0-7][0-9abcdefghjkmnpqrstvwxyz]{25}$/;
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const MAX_TYPEID_LENGTH = 90; // 63 (prefix) + 1 (separator) + 26 (suffix)

export interface DecodedTypeId {
  /** The type prefix; empty when the TypeID has none. */
  prefix: string;
  /** The UUID in canonical lower-case 8-4-4-4-12 form. */
  uuid: string;
}

export function isValidTypeIdPrefix(prefix: string): boolean {
  return PREFIX_PATTERN.test(prefix);
}

/** Encodes a UUID (any version, canonical text form) as a TypeID with the given prefix. */
export function encodeTypeId(prefix: string, uuid: string): string {
  if (!isValidTypeIdPrefix(prefix)) {
    throw new DomainError("invalid_id", `"${prefix}" is not a valid TypeID prefix`);
  }
  const normalized = uuid.toLowerCase();
  if (!UUID_PATTERN.test(normalized)) {
    throw new DomainError("invalid_id", "not a UUID in 8-4-4-4-12 hexadecimal form");
  }
  let value = BigInt(`0x${normalized.replaceAll("-", "")}`);
  const chars: string[] = new Array(26);
  for (let i = 25; i >= 0; i--) {
    chars[i] = ALPHABET.charAt(Number(value & 31n));
    value >>= 5n;
  }
  const suffix = chars.join("");
  return prefix === "" ? suffix : `${prefix}_${suffix}`;
}

/** Decodes and validates a TypeID. Throws `invalid_id` for anything the specification rejects. */
export function decodeTypeId(typeId: string): DecodedTypeId {
  if (typeId.length > MAX_TYPEID_LENGTH) {
    throw new DomainError("invalid_id", "TypeID is too long");
  }
  const separator = typeId.lastIndexOf("_");
  const prefix = separator === -1 ? "" : typeId.slice(0, separator);
  const suffix = separator === -1 ? typeId : typeId.slice(separator + 1);
  if (separator !== -1 && prefix === "") {
    throw new DomainError("invalid_id", "TypeID has a separator but no prefix");
  }
  if (!isValidTypeIdPrefix(prefix)) {
    throw new DomainError("invalid_id", "TypeID prefix must be lower-case letters and inner underscores");
  }
  if (!SUFFIX_PATTERN.test(suffix)) {
    throw new DomainError("invalid_id", "TypeID suffix must be 26 base32 characters");
  }
  let value = 0n;
  for (const char of suffix) {
    value = (value << 5n) | BigInt(ALPHABET.indexOf(char));
  }
  const hex = value.toString(16).padStart(32, "0");
  const uuid = `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
  return { prefix, uuid };
}
