import type { RouteContract } from "@centrava/schemas";
import { type CallHandler, type ExecutionContext, Injectable, type NestInterceptor } from "@nestjs/common";
import { Reflector } from "@nestjs/core";
import { map, type Observable } from "rxjs";
import { serializeResponse, validateRequest } from "./request-validation.js";
import { type RequestWithInput, ROUTE_CONTRACT, ROUTE_EXEMPTION, VALIDATED_INPUT } from "./route.js";

/** Applied globally: validates every request and serializes every response through its contract. */
@Injectable()
export class RequestValidationInterceptor implements NestInterceptor {
  constructor(private readonly reflector: Reflector) {}

  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    const handler = context.getHandler();
    if (this.reflector.get<string | undefined>(ROUTE_EXEMPTION, handler) !== undefined) return next.handle();
    const contract = this.reflector.get<RouteContract | undefined>(ROUTE_CONTRACT, handler);
    if (contract === undefined) {
      // The route meta-test prevents this; refusing is safer than serving unvalidated input.
      throw new Error(`${context.getClass().name}.${handler.name} has neither @Route nor @WithoutContract`);
    }
    const request = context.switchToHttp().getRequest<RequestWithInput>();
    request[VALIDATED_INPUT] = validateRequest(contract, request);
    return next.handle().pipe(map((result: unknown) => serializeResponse(contract, result)));
  }
}
