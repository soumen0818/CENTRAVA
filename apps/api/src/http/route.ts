// `@Route(contract)` mounts a handler from its contract in @centrava/schemas, so the method, path and
// success status cannot differ from the OpenAPI document. `@Input()` gives the handler the request
// as validated by `RequestValidationInterceptor`.
import type { RouteContract } from "@centrava/schemas";
import {
  applyDecorators,
  createParamDecorator,
  type ExecutionContext,
  HttpCode,
  RequestMapping,
  RequestMethod,
  SetMetadata,
} from "@nestjs/common";
import type { Request } from "express";

export const ROUTE_CONTRACT = "centrava:route-contract";
export const ROUTE_EXEMPTION = "centrava:route-exemption";

const METHODS = {
  get: RequestMethod.GET,
  post: RequestMethod.POST,
  put: RequestMethod.PUT,
  patch: RequestMethod.PATCH,
  delete: RequestMethod.DELETE,
} as const;

/** `/v1/customers/{customer}` (OpenAPI) → `/v1/customers/:customer` (Express). */
export function toExpressPath(path: string): string {
  return path.replace(/\{([a-z_]+)\}/g, ":$1");
}

/** Mounts the handler for a contract. Use it inside a `@Controller()` that has no path of its own. */
export function Route(contract: RouteContract): MethodDecorator {
  return applyDecorators(
    SetMetadata(ROUTE_CONTRACT, contract),
    RequestMapping({ path: toExpressPath(contract.path), method: METHODS[contract.method] }),
    HttpCode(contract.response.status),
  );
}

/**
 * Marks a route that is deliberately not part of the API contract (for example the HTML reference
 * page). It is not validated and not in the OpenAPI document; the reason is required for review.
 */
export function WithoutContract(reason: string): MethodDecorator {
  return SetMetadata(ROUTE_EXEMPTION, reason);
}

export const VALIDATED_INPUT = Symbol("centrava:validated-input");

export type RequestWithInput = Request & { [VALIDATED_INPUT]?: unknown };

/** The validated `{ params, query, body }`; type it with `RouteInput<typeof contract>`. */
export const Input = createParamDecorator((_data: unknown, context: ExecutionContext): unknown => {
  const request = context.switchToHttp().getRequest<RequestWithInput>();
  if (!(VALIDATED_INPUT in request)) {
    throw new Error("@Input() used on a route that was not validated (missing @Route contract?)");
  }
  return request[VALIDATED_INPUT];
});
