// @centrava/core: foundations shared by every package. Environment parsing lives in the
// separate entry point `@centrava/core/env`.
export {
  DOMAIN_ERROR_CODES,
  DomainError,
  type DomainErrorCode,
  type DomainErrorOptions,
  type ErrorDetails,
  isDomainError,
} from "./errors/domain-error.js";
export {
  ID_PREFIXES,
  type IdKind,
  type IdOf,
  type IdPrefix,
  isPublicId,
  newId,
  newUuid,
  parsePublicId,
  type TypedId,
  toPublicId,
  type Uuid,
} from "./ids/ids.js";
export { type DecodedTypeId, decodeTypeId, encodeTypeId, isValidTypeIdPrefix } from "./ids/typeid.js";
export {
  formatAmount,
  I128_MAX,
  I128_MIN,
  MAX_DECIMALS,
  parseAmount,
  parseRawAmount,
  type RawAmount,
  rawAmount,
  rawAmountToString,
} from "./money/amount.js";
export { err, ok, type Result } from "./result.js";
