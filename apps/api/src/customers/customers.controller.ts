import { parsePublicId } from "@centrava/core";
import {
  createCustomer,
  getCustomer,
  listCustomers,
  type RouteInput,
  type RouteOutput,
  updateCustomer,
} from "@centrava/schemas";
import { Controller } from "@nestjs/common";
import { CurrentPrincipal, type Principal } from "../auth/principal.js";
import { Input, Route } from "../http/route.js";
import { CustomersService } from "./customers.service.js";

type Customer = RouteOutput<typeof getCustomer>;

@Controller()
export class CustomersController {
  constructor(private readonly customers: CustomersService) {}

  @Route(createCustomer)
  create(
    @CurrentPrincipal() principal: Principal,
    @Input() input: RouteInput<typeof createCustomer>,
  ): Promise<Customer> {
    return this.customers.create(principal, input.body);
  }

  @Route(listCustomers)
  list(
    @CurrentPrincipal() principal: Principal,
    @Input() input: RouteInput<typeof listCustomers>,
  ): Promise<RouteOutput<typeof listCustomers>> {
    return this.customers.list(principal, input.query);
  }

  @Route(getCustomer)
  get(@CurrentPrincipal() principal: Principal, @Input() input: RouteInput<typeof getCustomer>): Promise<Customer> {
    return this.customers.get(principal, parsePublicId("cus", input.params.id));
  }

  @Route(updateCustomer)
  update(
    @CurrentPrincipal() principal: Principal,
    @Input() input: RouteInput<typeof updateCustomer>,
  ): Promise<Customer> {
    return this.customers.update(principal, parsePublicId("cus", input.params.id), input.body);
  }
}
