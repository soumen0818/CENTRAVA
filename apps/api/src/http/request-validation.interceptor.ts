import type { AppDatabase } from "@centrava/db";
import type { RouteContract } from "@centrava/schemas";
import { type CallHandler, type ExecutionContext, Inject, Injectable, type NestInterceptor } from "@nestjs/common";
import { Reflector } from "@nestjs/core";
import type { Response } from "express";
import { map, mergeMap, type Observable } from "rxjs";
import { AuditService, originOf } from "../audit/audit.service.js";
import { AUDITED, type AuditedOptions } from "../audit/audited.js";
import { PRINCIPAL, type RequestWithPrincipal } from "../auth/principal.js";
import { APP_DATABASE } from "../database/database.module.js";
import { IdempotencyService } from "./idempotency.js";
import { validateRequest } from "./request-validation.js";
import { type Reply, sendWithStatus, toReply } from "./response-status.js";
import { type RequestWithInput, ROUTE_CONTRACT, ROUTE_EXEMPTION, VALIDATED_INPUT } from "./route.js";

/**
 * Applied globally: validates every request, applies the route's `Idempotency-Key` rules, and
 * serializes every response through its contract. Runs after the access guard, so a stored response
 * is only replayed to a caller allowed to make the request.
 */
@Injectable()
export class RequestValidationInterceptor implements NestInterceptor {
  constructor(
    private readonly reflector: Reflector,
    private readonly idempotency: IdempotencyService,
    private readonly audit: AuditService,
    @Inject(APP_DATABASE) private readonly database: AppDatabase,
  ) {}

  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    const handler = context.getHandler();
    if (this.reflector.get<string | undefined>(ROUTE_EXEMPTION, handler) !== undefined) return next.handle();
    const contract = this.reflector.get<RouteContract | undefined>(ROUTE_CONTRACT, handler);
    if (contract === undefined) {
      // The route meta-test prevents this; refusing is safer than serving unvalidated input.
      throw new Error(`${context.getClass().name}.${handler.name} has neither @Route nor @WithoutContract`);
    }
    const http = context.switchToHttp();
    const request = http.getRequest<RequestWithInput>();
    request[VALIDATED_INPUT] = validateRequest(contract, request);
    const audited = this.reflector.get<AuditedOptions | undefined>(AUDITED, handler);
    const respond = () => {
      const replies = next.handle().pipe(map((result: unknown) => toReply(contract, result)));
      return audited === undefined
        ? replies
        : replies.pipe(mergeMap((reply) => this.writeAudit(request, audited, reply)));
    };
    const response = http.getResponse<Response>();
    return this.idempotency.handle(contract, request, response, respond, { transactional: audited !== undefined }).pipe(
      map((reply) => {
        if (reply.status !== contract.response.status) sendWithStatus(response, reply.status);
        return reply.body;
      }),
    );
  }

  /** Inside the request's shared transaction: this `tenantTx` joins it. */
  private async writeAudit(request: RequestWithInput, audited: AuditedOptions, reply: Reply): Promise<Reply> {
    const body = reply.body;
    const principal = (request as RequestWithPrincipal)[PRINCIPAL];
    if (principal === undefined) throw new Error("@Audited is only for routes with a permission");
    await this.database.tenantTx(principal, (tx) =>
      this.audit.record(tx, principal, originOf(request), {
        action: audited.action,
        target: audited.target(body),
        metadata: audited.metadata?.(body),
        organizationWide: audited.organizationWide,
      }),
    );
    return reply;
  }
}
