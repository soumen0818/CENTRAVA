import { parsePublicId } from "@centrava/core";
import { getException, listExceptions, type RouteInput, type RouteOutput, updateException } from "@centrava/schemas";
import { Controller, Req } from "@nestjs/common";
import type { Request } from "express";
import { originOf } from "../audit/audit.service.js";
import { CurrentPrincipal, type Principal } from "../auth/principal.js";
import { Input, Route } from "../http/route.js";
import { type ExceptionResponse, ExceptionsService } from "./exceptions.service.js";

@Controller()
export class ExceptionsController {
  constructor(private readonly exceptions: ExceptionsService) {}

  @Route(listExceptions)
  list(
    @CurrentPrincipal() principal: Principal,
    @Input() input: RouteInput<typeof listExceptions>,
  ): Promise<RouteOutput<typeof listExceptions>> {
    return this.exceptions.list(principal, input.query);
  }

  @Route(getException)
  get(
    @CurrentPrincipal() principal: Principal,
    @Input() input: RouteInput<typeof getException>,
  ): Promise<ExceptionResponse> {
    return this.exceptions.get(principal, parsePublicId("exc", input.params.id), input.query["expand[]"]);
  }

  @Route(updateException)
  update(
    @CurrentPrincipal() principal: Principal,
    @Input() input: RouteInput<typeof updateException>,
    @Req() request: Request,
  ): Promise<ExceptionResponse> {
    return this.exceptions.update(principal, parsePublicId("exc", input.params.id), input, originOf(request));
  }
}
