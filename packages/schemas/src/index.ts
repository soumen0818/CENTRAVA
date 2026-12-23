// @centrava/schemas: the API contract. Zod schemas for every route, the error catalogue and the
// OpenAPI document generated from them (ADR-0011).
export {
  defineRoute,
  type HttpMethod,
  type RouteContract,
  type RouteInput,
  type RouteOutput,
  type RouteRequest,
  type RouteResponse,
  routeErrorCodes,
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
