// Centrava IDs (ADR-0017). Database primary keys are UUIDv7 (time-ordered, good index locality);
// the API shows TypeIDs such as `cus_01jfz6…` so an ID says what it identifies. Parsing an ID
// always names the expected prefix, so a deposit ID can never be used where a customer ID belongs.
import { v7 } from "uuid";
import { DomainError } from "../errors/domain-error.js";
import { decodeTypeId, encodeTypeId } from "./typeid.js";

/** Public ID prefixes, one per table (docs/architecture/data-model.md §5). Never change a value. */
export const ID_PREFIXES = {
  organization: "org",
  user: "usr",
  member: "mem",
  invitation: "inv",
  asset: "ast",
  destination: "dst",
  customer: "cus",
  depositAddress: "addr",
  chainEvent: "cev",
  apiKey: "key",
  deposit: "dep",
  outflow: "out",
  journalEntry: "je",
  ledgerAccount: "acct",
  exception: "exc",
  reconciliationRun: "rec",
  outboxEvent: "evt",
  webhookEndpoint: "we",
  webhookDelivery: "wd",
  auditLog: "aud",
} as const;

export type IdKind = keyof typeof ID_PREFIXES;
export type IdPrefix = (typeof ID_PREFIXES)[IdKind];

declare const uuidBrand: unique symbol;
declare const idBrand: unique symbol;

/** A UUID in canonical lower-case form: the database primary key. */
export type Uuid = string & { readonly [uuidBrand]: true };

/** A public TypeID whose prefix is known to be `P`, e.g. `TypedId<"cus">`. */
export type TypedId<P extends IdPrefix> = `${P}_${string}` & { readonly [idBrand]: P };

/** The public ID type for a kind of object, e.g. `IdOf<"customer">` is `TypedId<"cus">`. */
export type IdOf<K extends IdKind> = TypedId<(typeof ID_PREFIXES)[K]>;

/** A new time-ordered UUIDv7 (RFC 9562), generated from a cryptographically secure source. */
export function newUuid(): Uuid {
  return v7() as Uuid;
}

/** The public TypeID for a database UUID. */
export function toPublicId<P extends IdPrefix>(prefix: P, uuid: Uuid): TypedId<P> {
  return encodeTypeId(prefix, uuid) as TypedId<P>;
}

/** A new UUIDv7 and its public TypeID. */
export function newId<P extends IdPrefix>(prefix: P): { uuid: Uuid; id: TypedId<P> } {
  const uuid = newUuid();
  return { uuid, id: toPublicId(prefix, uuid) };
}

/**
 * Parses a public ID that must have the given prefix and returns its database UUID. Throws
 * `invalid_id` when the value is malformed or is an ID of another kind.
 */
export function parsePublicId<P extends IdPrefix>(prefix: P, value: string): Uuid {
  const decoded = decodeTypeId(value);
  if (decoded.prefix !== prefix) {
    throw new DomainError("invalid_id", `expected an ID starting with "${prefix}_"`, {
      details: { expected_prefix: prefix },
    });
  }
  return decoded.uuid as Uuid;
}

/** Type guard: true when `value` is a well-formed public ID with the given prefix. */
export function isPublicId<P extends IdPrefix>(prefix: P, value: string): value is TypedId<P> {
  try {
    parsePublicId(prefix, value);
    return true;
  } catch {
    return false;
  }
}
