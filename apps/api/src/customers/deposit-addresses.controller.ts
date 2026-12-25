import { parsePublicId } from "@centrava/core";
import {
  createDepositAddress,
  disableDepositAddress,
  getDepositAddress,
  listDepositAddresses,
  type RouteInput,
  type RouteOutput,
  sendTestDeposit,
} from "@centrava/schemas";
import { Controller, Req } from "@nestjs/common";
import type { Request } from "express";
import { originOf } from "../audit/audit.service.js";
import { CurrentPrincipal, type Principal } from "../auth/principal.js";
import type { Existing } from "../http/response-status.js";
import { Input, Route } from "../http/route.js";
import { DepositAddressesService } from "./deposit-addresses.service.js";
import { TestDepositsService } from "./test-deposits.service.js";

type DepositAddress = RouteOutput<typeof getDepositAddress>;

@Controller()
export class DepositAddressesController {
  constructor(
    private readonly addresses: DepositAddressesService,
    private readonly testDeposits: TestDepositsService,
  ) {}

  /** 201 with a new address, 200 with the customer's existing one. */
  @Route(createDepositAddress)
  getOrCreate(
    @CurrentPrincipal() principal: Principal,
    @Input() input: RouteInput<typeof createDepositAddress>,
  ): Promise<DepositAddress | Existing<DepositAddress>> {
    return this.addresses.getOrCreate(principal, input.body);
  }

  @Route(listDepositAddresses)
  list(
    @CurrentPrincipal() principal: Principal,
    @Input() input: RouteInput<typeof listDepositAddresses>,
  ): Promise<RouteOutput<typeof listDepositAddresses>> {
    return this.addresses.list(principal, input.query);
  }

  @Route(getDepositAddress)
  get(
    @CurrentPrincipal() principal: Principal,
    @Input() input: RouteInput<typeof getDepositAddress>,
  ): Promise<DepositAddress> {
    return this.addresses.get(principal, parsePublicId("addr", input.params.id));
  }

  @Route(disableDepositAddress)
  disable(
    @CurrentPrincipal() principal: Principal,
    @Input() input: RouteInput<typeof disableDepositAddress>,
    @Req() request: Request,
  ): Promise<DepositAddress> {
    return this.addresses.disable(principal, parsePublicId("addr", input.params.id), originOf(request));
  }

  /** Testnet only: a real payment of play money to the address. */
  @Route(sendTestDeposit)
  sendTest(
    @CurrentPrincipal() principal: Principal,
    @Input() input: RouteInput<typeof sendTestDeposit>,
  ): Promise<RouteOutput<typeof sendTestDeposit>> {
    return this.testDeposits.send(principal, parsePublicId("addr", input.params.id));
  }
}
