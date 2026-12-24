import { parsePublicId } from "@centrava/core";
import {
  createReconciliationRun,
  getReconciliationRun,
  listReconciliationRuns,
  type RouteInput,
  type RouteOutput,
} from "@centrava/schemas";
import { Controller, Req } from "@nestjs/common";
import type { Request } from "express";
import { originOf } from "../audit/audit.service.js";
import { CurrentPrincipal, type Principal } from "../auth/principal.js";
import { Input, Route } from "../http/route.js";
import { ReconciliationRunsService } from "./reconciliation-runs.service.js";

@Controller()
export class ReconciliationRunsController {
  constructor(private readonly runs: ReconciliationRunsService) {}

  @Route(createReconciliationRun)
  create(
    @CurrentPrincipal() principal: Principal,
    @Input() input: RouteInput<typeof createReconciliationRun>,
    @Req() request: Request,
  ): Promise<RouteOutput<typeof createReconciliationRun>> {
    return this.runs.create(principal, input.body, originOf(request));
  }

  @Route(listReconciliationRuns)
  list(
    @CurrentPrincipal() principal: Principal,
    @Input() input: RouteInput<typeof listReconciliationRuns>,
  ): Promise<RouteOutput<typeof listReconciliationRuns>> {
    return this.runs.list(principal, input.query);
  }

  @Route(getReconciliationRun)
  get(
    @CurrentPrincipal() principal: Principal,
    @Input() input: RouteInput<typeof getReconciliationRun>,
  ): Promise<RouteOutput<typeof getReconciliationRun>> {
    return this.runs.get(principal, parsePublicId("rec", input.params.id));
  }
}
