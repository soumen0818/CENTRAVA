// A route contract describes one endpoint once: method, path, request and response schemas, and the
// error codes it can return. The API mounts and validates routes from contracts, the OpenAPI
// document is generated from them, and the SDK and dashboard get their types from them
// (ADR-0011: code-first, single source).
import type { z } from "zod";
import type { Permission } from "../access/permissions.js";
import type { ErrorCode } from "../errors/catalogue.js";

export type HttpMethod = "get" | "post" | "put" | "patch" | "delete";

/** Request parts. Object schemas must be strict (`z.strictObject`): unknown input is an error. */
export interface RouteRequest {
  readonly params?: z.ZodObject;
  readonly query?: z.ZodObject;
  readonly body?: z.ZodType;
}

export interface RouteResponse {
  readonly status: 200 | 201 | 202 | 204;
  readonly description: string;
  /** Omitted only for 204 No Content. */
  readonly schema?: z.ZodType;
  /**
   * Get-or-create routes: when the object already existed, it is returned with this status (same
   * schema) instead of `status` (api-guidelines.md §1).
   */
  readonly existing?: { readonly status: 200; readonly description: string };
}

/**
 * Who may call a route. Protected routes name the one permission they need (security-architecture
 * §2.3); the caller is a signed-in member (session cookie + `Centrava-Environment`) or an API key.
 * Public routes state why they need no authentication, for review.
 */
export type RouteAccess = { readonly permission: Permission } | { readonly public: string };

/**
 * `Idempotency-Key` support (api-guidelines.md §8). Protected `POST` routes accept the header by
 * default; `"required"` makes it mandatory (money-moving and recording endpoints). A route whose
 * response must never be stored (for example one that returns a secret) opts out with a reason, and
 * then refuses the header instead of silently ignoring it.
 */
export type RouteIdempotency = "required" | { readonly unsupported: string };

export interface RouteContract {
  /** Unique, camelCase; becomes the OpenAPI operationId and the SDK method name. */
  readonly operationId: string;
  readonly method: HttpMethod;
  /** Full path in OpenAPI form, e.g. `/v1/customers/{customer}`. */
  readonly path: `/${string}`;
  readonly tag: string;
  readonly summary: string;
  /** Required: there is no default, so a route cannot be left open by accident. */
  readonly access: RouteAccess;
  readonly description?: string;
  readonly request?: RouteRequest;
  readonly response: RouteResponse;
  /**
   * Error codes this route returns because of what it does (for example `resource_not_found`).
   * Codes every route can return (`internal_error`, `invalid_request`, `unknown_parameter`, and the
   * validation and body codes when the route takes input) are added automatically.
   */
  readonly errors?: readonly ErrorCode[];
  /** Only for protected `POST` routes; see `RouteIdempotency`. */
  readonly idempotency?: RouteIdempotency;
  /**
   * Every route is rate-limited (api-guidelines.md §9) unless it states why not, for review. Only
   * public routes can be exempt (health probes); authenticated callers always have a budget.
   */
  readonly rateLimit?: { readonly exempt: string };
}

/** Declares a route contract; the `const` type parameter keeps literal types for inference. */
export function defineRoute<const C extends RouteContract>(contract: C): C {
  return contract;
}

type Output<S> = S extends z.ZodType ? z.output<S> : undefined;

/** The validated input a handler receives for a contract. */
export interface RouteInput<C extends RouteContract> {
  readonly params: Output<NonNullable<C["request"]>["params"]>;
  readonly query: Output<NonNullable<C["request"]>["query"]>;
  readonly body: Output<NonNullable<C["request"]>["body"]>;
}

/** What a handler must return for a contract. */
export type RouteOutput<C extends RouteContract> = C["response"]["schema"] extends z.ZodType
  ? z.input<C["response"]["schema"]>
  : undefined;

/** The permission a protected route needs; undefined for public routes. */
export function routePermission(contract: RouteContract): Permission | undefined {
  return "permission" in contract.access ? contract.access.permission : undefined;
}

/**
 * How a route treats `Idempotency-Key`: `"optional"` (the default for protected `POST` routes),
 * `"required"`, or `"unsupported"` (public routes, other methods, and routes that opt out).
 */
export function routeIdempotency(contract: RouteContract): "required" | "optional" | "unsupported" {
  if (contract.method !== "post" || routePermission(contract) === undefined) {
    if (contract.idempotency !== undefined) {
      throw new Error(`${contract.operationId}: idempotency applies only to protected POST routes`);
    }
    return "unsupported";
  }
  if (contract.idempotency === undefined) return "optional";
  return contract.idempotency === "required" ? "required" : "unsupported";
}

/** Whether the route is rate-limited (all but exempt public routes). */
export function routeRateLimited(contract: RouteContract): boolean {
  if (contract.rateLimit === undefined) return true;
  if (routePermission(contract) !== undefined) {
    throw new Error(`${contract.operationId}: only public routes can be exempt from rate limits`);
  }
  if (contract.rateLimit.exempt.trim().length === 0)
    throw new Error(`${contract.operationId}: exemption needs a reason`);
  return false;
}

/** Errors every protected route can return while the caller is authenticated and authorized. */
export const ACCESS_ERROR_CODES = [
  "unauthenticated",
  "api_key_revoked",
  "api_key_expired",
  "permission_denied",
  "environment_disabled",
  "no_active_organization",
  "two_factor_required",
  "origin_not_allowed",
] as const satisfies readonly ErrorCode[];

/** Error codes a route can return: its own plus the automatic ones (see `RouteContract.errors`). */
export function routeErrorCodes(contract: RouteContract): ErrorCode[] {
  const codes = new Set<ErrorCode>(contract.errors ?? []);
  const request = contract.request;
  if (routePermission(contract) !== undefined) for (const code of ACCESS_ERROR_CODES) codes.add(code);
  // Every route rejects query parameters it does not declare, and a body it does not take.
  codes.add("invalid_request");
  codes.add("unknown_parameter");
  if (request?.params !== undefined || request?.query !== undefined || request?.body !== undefined) {
    codes.add("validation_failed");
  }
  if (request?.body !== undefined) {
    codes.add("payload_too_large");
    codes.add("unsupported_media_type");
  }
  const idempotency = routeIdempotency(contract);
  if (idempotency !== "unsupported") {
    codes.add("idempotency_key_reused");
    codes.add("idempotency_request_in_progress");
  }
  if (idempotency === "required") codes.add("idempotency_key_missing");
  if (routeRateLimited(contract)) codes.add("rate_limited");
  codes.add("internal_error");
  return [...codes];
}
