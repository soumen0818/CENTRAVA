import { parsePublicId } from "@centrava/core";
import {
  getDeposit,
  getOutflow,
  listDeposits,
  listDepositTotals,
  listOutflows,
  type RouteInput,
  type RouteOutput,
} from "@centrava/schemas";
import { Controller } from "@nestjs/common";
import { CurrentPrincipal, type Principal } from "../auth/principal.js";
import { Input, Route } from "../http/route.js";
import { MovementsService } from "./movements.service.js";

@Controller()
export class MovementsController {
  constructor(private readonly movements: MovementsService) {}

  @Route(listDeposits)
  listDeposits(
    @CurrentPrincipal() principal: Principal,
    @Input() input: RouteInput<typeof listDeposits>,
  ): Promise<RouteOutput<typeof listDeposits>> {
    return this.movements.listDeposits(principal, input.query);
  }

  @Route(listDepositTotals)
  depositTotals(
    @CurrentPrincipal() principal: Principal,
    @Input() input: RouteInput<typeof listDepositTotals>,
  ): Promise<RouteOutput<typeof listDepositTotals>> {
    return this.movements.depositTotals(principal, input.query);
  }

  @Route(getDeposit)
  getDeposit(
    @CurrentPrincipal() principal: Principal,
    @Input() input: RouteInput<typeof getDeposit>,
  ): Promise<RouteOutput<typeof getDeposit>> {
    return this.movements.getDeposit(principal, parsePublicId("dep", input.params.id), input.query);
  }

  @Route(listOutflows)
  listOutflows(
    @CurrentPrincipal() principal: Principal,
    @Input() input: RouteInput<typeof listOutflows>,
  ): Promise<RouteOutput<typeof listOutflows>> {
    return this.movements.listOutflows(principal, input.query);
  }

  @Route(getOutflow)
  getOutflow(
    @CurrentPrincipal() principal: Principal,
    @Input() input: RouteInput<typeof getOutflow>,
  ): Promise<RouteOutput<typeof getOutflow>> {
    return this.movements.getOutflow(principal, parsePublicId("out", input.params.id), input.query);
  }
}
