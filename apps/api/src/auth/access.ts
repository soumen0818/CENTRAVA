// Who may call each handler. Contract routes carry their access in the contract (`access`); routes
// without a contract (the reference page, Better Auth's endpoints) must say `@Public(reason)`.
// Anything else is denied by `AccessGuard`, and the route-table meta-test fails the build.
import { type Permission, type RouteContract, routePermission, routeRateLimited } from "@centrava/schemas";
import { SetMetadata } from "@nestjs/common";
import { METHOD_METADATA } from "@nestjs/common/constants.js";
import { ROUTE_CONTRACT } from "../http/route.js";

export const PUBLIC_ROUTE = "centrava:public-route";
/** Whether requests to this handler take a rate-limit token (all but contracts that are exempt). */
export function isRateLimited(handler: object): boolean {
  const contract = Reflect.getMetadata(ROUTE_CONTRACT, handler) as RouteContract | undefined;
  return contract === undefined || routeRateLimited(contract);
}

/** Marks a route without a contract that needs no authentication; the reason is for review. */
export function Public(reason: string): MethodDecorator {
  return SetMetadata(PUBLIC_ROUTE, reason);
}

export type HandlerAccess =
  | { readonly kind: "public"; readonly reason: string }
  | { readonly kind: "permission"; readonly permission: Permission };

/**
 * The access a handler declares, or undefined when it declares none or two conflicting ones (both
 * a contract and `@Public`). Undefined means: deny.
 */
export function accessOf(handler: object): HandlerAccess | undefined {
  const contract = Reflect.getMetadata(ROUTE_CONTRACT, handler) as RouteContract | undefined;
  const publicReason = Reflect.getMetadata(PUBLIC_ROUTE, handler) as string | undefined;
  if (contract !== undefined && publicReason !== undefined) return undefined;
  if (publicReason !== undefined)
    return publicReason.trim().length > 0 ? { kind: "public", reason: publicReason } : undefined;
  if (contract === undefined) return undefined;
  const permission = routePermission(contract);
  if (permission !== undefined) return { kind: "permission", permission };
  const reason = "public" in contract.access ? contract.access.public : "";
  return reason.trim().length > 0 ? { kind: "public", reason } : undefined;
}

/**
 * Handlers of these controllers that declare no access, or conflicting access, as
 * `Controller.method`. The route-table meta-test requires this list to be empty.
 */
export function handlersWithoutAccess(controllers: readonly (abstract new (...args: never[]) => unknown)[]): string[] {
  return controllers.flatMap((controller) => {
    const prototype = controller.prototype as Record<string, unknown>;
    return Object.getOwnPropertyNames(prototype)
      .filter((name) => name !== "constructor" && typeof prototype[name] === "function")
      .filter((name) => Reflect.getMetadata(METHOD_METADATA, prototype[name] as object) !== undefined)
      .filter((name) => accessOf(prototype[name] as object) === undefined)
      .map((name) => `${controller.name}.${name}`);
  });
}
