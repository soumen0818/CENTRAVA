// Customers (P5-T09): the business's users, known by its own `external_ref`.
import { newUuid, parsePublicId, toPublicId, type Uuid } from "@centrava/core";
import {
  type AppDatabase,
  type CustomerRecord,
  findCustomer,
  insertCustomer,
  listCustomers,
  updateCustomer,
} from "@centrava/db";
import {
  type createCustomer,
  DEFAULT_PAGE_SIZE,
  type listCustomers as listRoute,
  type RouteInput,
  type RouteOutput,
  type updateCustomer as updateRoute,
} from "@centrava/schemas";
import { Inject, Injectable } from "@nestjs/common";
import type { Principal } from "../auth/principal.js";
import { APP_DATABASE } from "../database/database.module.js";
import { ApiError } from "../http/api-error.js";

type CustomerResponse = RouteOutput<typeof createCustomer>;

export function toCustomerResponse(customer: CustomerRecord): CustomerResponse {
  return {
    id: toPublicId("cus", customer.id as Uuid),
    object: "customer",
    environment: customer.environment,
    external_ref: customer.externalRef,
    display_name: customer.displayName,
    metadata: customer.metadata as Record<string, string>,
    status: customer.status,
    created_at: customer.createdAt.toISOString(),
    updated_at: customer.updatedAt.toISOString(),
  };
}

export const customerNotFound = () => new ApiError("resource_not_found", "No customer with this ID.");

@Injectable()
export class CustomersService {
  constructor(@Inject(APP_DATABASE) private readonly database: AppDatabase) {}

  async create(principal: Principal, body: RouteInput<typeof createCustomer>["body"]): Promise<CustomerResponse> {
    const customer = await this.database.tenantTx(principal, (tx) =>
      insertCustomer(tx, {
        id: newUuid(),
        orgId: principal.orgId,
        environment: principal.environment,
        externalRef: body.external_ref,
        displayName: body.display_name ?? null,
        metadata: body.metadata ?? {},
      }),
    );
    if (customer === undefined) {
      throw new ApiError("external_ref_taken", "Another customer in this environment already has this external_ref.");
    }
    return toCustomerResponse(customer);
  }

  async list(
    principal: Principal,
    query: RouteInput<typeof listRoute>["query"],
  ): Promise<RouteOutput<typeof listRoute>> {
    const startingAfter = query.starting_after === undefined ? undefined : parsePublicId("cus", query.starting_after);
    const page = await this.database.tenantTx(principal, (tx) =>
      listCustomers(tx, { limit: query.limit ?? DEFAULT_PAGE_SIZE, startingAfter, externalRef: query.external_ref }),
    );
    const data = page.customers.map(toCustomerResponse);
    return {
      object: "list",
      data,
      has_more: page.hasMore,
      next_cursor: page.hasMore ? (data.at(-1)?.id ?? null) : null,
    };
  }

  async get(principal: Principal, id: string): Promise<CustomerResponse> {
    const customer = await this.database.tenantTx(principal, (tx) => findCustomer(tx, id));
    if (customer === undefined) throw customerNotFound();
    return toCustomerResponse(customer);
  }

  async update(
    principal: Principal,
    id: string,
    body: RouteInput<typeof updateRoute>["body"],
  ): Promise<CustomerResponse> {
    const customer = await this.database.tenantTx(principal, (tx) =>
      updateCustomer(tx, id, { displayName: body.display_name, metadata: body.metadata, status: body.status }),
    );
    if (customer === undefined) throw customerNotFound();
    return toCustomerResponse(customer);
  }
}
