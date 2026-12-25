// @centrava/schemas: the API contract. Zod schemas for every route, the error catalogue and the
// OpenAPI document generated from them (ADR-0011).

export { ACCEPTED_TERMS_FIELD, LEGAL_VERSION } from "./access/legal.js";
export {
  isValidOrganizationSlug,
  ORGANIZATION_SLUG_PATTERN,
  RESERVED_ORGANIZATION_SLUGS,
} from "./access/organization-slug.js";
export {
  API_KEY_PERMISSIONS,
  API_KEY_PRESETS,
  isPermission,
  isRole,
  PERMISSIONS,
  type Permission,
  ROLE_PERMISSIONS,
  ROLES,
  type Role,
} from "./access/permissions.js";
export {
  AUDIT_ACTION_NAMES,
  AUDIT_ACTIONS,
  AUDIT_TARGET_TYPE_NAMES,
  AUDIT_TARGET_TYPES,
  type AuditAction,
  type AuditTargetType,
} from "./audit/audit-actions.js";
export {
  AssetRefSchema,
  DEFAULT_PAGE_SIZE,
  listOf,
  MAX_PAGE_SIZE,
  paginationQuery,
  publicId,
  timestamp,
} from "./contract/common.js";
export {
  ACCESS_ERROR_CODES,
  defineRoute,
  type HttpMethod,
  type RouteAccess,
  type RouteContract,
  type RouteIdempotency,
  type RouteInput,
  type RouteOutput,
  type RouteRequest,
  type RouteResponse,
  routeErrorCodes,
  routeIdempotency,
  routePermission,
  routeRateLimited,
} from "./contract/route.js";
export {
  ERROR_CATALOGUE,
  ERROR_CODES,
  ERROR_TYPE_BASE_URL,
  type ErrorCode,
  type ErrorDefinition,
  errorTypeUri,
  isErrorCode,
} from "./errors/catalogue.js";
export { type InputLocation, MAX_FIELD_ERRORS, toFieldErrors } from "./errors/field-errors.js";
export {
  FIELD_ERROR_CODES,
  type FieldError,
  type FieldErrorCode,
  FieldErrorSchema,
  PROBLEM_CONTENT_TYPE,
  type Problem,
  ProblemSchema,
} from "./errors/problem.js";
export { API_CONTRACT_VERSION, buildOpenApiDocument, type OpenApiDocument } from "./openapi/document.js";
export * from "./routes/index.js";
