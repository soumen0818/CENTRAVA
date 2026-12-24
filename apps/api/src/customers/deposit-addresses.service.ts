// Deposit addresses (P5-T09): get-or-create with a fresh random routing ID, and disabling. The
// routing ID's uniqueness is the database's job (UNIQUE (destination_id, routing_id)); a collision
// only means drawing again. A request always carries an Idempotency-Key, so a retry returns the
// same address instead of a second one.
import { newUuid, parsePublicId, toPublicId, type Uuid } from "@centrava/core";
import {
  type AppDatabase,
  type DepositAddressRecord,
  disableDepositAddress,
  findActiveDepositAddress,
  findCustomer,
  findDepositAddress,
  findDestination,
  insertDepositAddress,
  listDepositAddresses,
} from "@centrava/db";
import {
  type createDepositAddress,
  DEFAULT_PAGE_SIZE,
  type listDepositAddresses as listRoute,
  type RouteInput,
  type RouteOutput,
} from "@centrava/schemas";
import {
  allocateRoutingId,
  availableStrategies,
  type RoutingStrategy,
  type RoutingStrategyId,
  routingStrategy,
} from "@centrava/stellar";
import { Inject, Injectable } from "@nestjs/common";
import { AuditService, type RequestOrigin } from "../audit/audit.service.js";
import type { Principal } from "../auth/principal.js";
import { APP_DATABASE } from "../database/database.module.js";
import { ApiError } from "../http/api-error.js";
import { type Existing, existing } from "../http/response-status.js";
import { customerNotFound } from "./customers.service.js";

type DepositAddressResponse = RouteOutput<typeof createDepositAddress>;

const INSTRUCTIONS: Readonly<Record<RoutingStrategyId, DepositAddressResponse["instructions"]>> = {
  "stellar.muxed_contract": {
    summary:
      "Send an allowed token to this W… address from a wallet that supports token transfers to muxed contract addresses (Soroban, CAP-84). A classic payment operation cannot reach it.",
    supports_classic_payments: false,
  },
  "stellar.muxed_account": {
    summary: "Send an allowed asset to this M… address. No memo is needed.",
    supports_classic_payments: true,
  },
  "stellar.memo_id": {
    summary:
      "Send an allowed asset to this G… address with the memo ID shown. A payment without that exact memo cannot be credited to the customer.",
    supports_classic_payments: true,
  },
};

export function toDepositAddressResponse(address: DepositAddressRecord): DepositAddressResponse {
  return {
    id: toPublicId("addr", address.id as Uuid),
    object: "deposit_address",
    environment: address.environment,
    customer: toPublicId("cus", address.customerId as Uuid),
    destination: toPublicId("dst", address.destinationId as Uuid),
    network: address.network,
    strategy: address.strategy,
    address: address.encodedAddress,
    memo: address.memoType === "id" && address.memoValue !== null ? { type: "id", value: address.memoValue } : null,
    routing_id: address.routingId.toString(),
    status: address.status,
    instructions: INSTRUCTIONS[address.strategy],
    created_at: address.createdAt.toISOString(),
    disabled_at: address.disabledAt?.toISOString() ?? null,
  };
}

function actorId(principal: Principal): string {
  return principal.actor.type === "user" ? principal.actor.userId : principal.actor.apiKeyId;
}

const unsupported = (message: string) => new ApiError("routing_strategy_unsupported", message);

/** The strategy to use: the one asked for if it is offered and fits, else the MVP one for the kind. */
function chooseStrategy(requested: RoutingStrategyId | undefined, kind: "vault_contract" | "stellar_account") {
  const offered = availableStrategies();
  if (requested === undefined) {
    const strategy = offered.find((candidate) => candidate.destinationKind === kind);
    if (strategy === undefined) throw unsupported(`No routing strategy is offered yet for ${kind} destinations.`);
    return strategy;
  }
  const strategy: RoutingStrategy = routingStrategy(requested);
  if (!offered.includes(strategy)) throw unsupported(`${requested} arrives in Beta.`);
  if (strategy.destinationKind !== kind)
    throw unsupported(`${requested} needs a ${strategy.destinationKind} destination.`);
  return strategy;
}

@Injectable()
export class DepositAddressesService {
  constructor(
    @Inject(APP_DATABASE) private readonly database: AppDatabase,
    private readonly audit: AuditService,
  ) {}

  async getOrCreate(
    principal: Principal,
    body: RouteInput<typeof createDepositAddress>["body"],
  ): Promise<DepositAddressResponse | Existing<DepositAddressResponse>> {
    const customerId = parsePublicId("cus", body.customer);
    const destinationId = parsePublicId("dst", body.destination);
    return this.database.tenantTx(principal, async (tx) => {
      const customer = await findCustomer(tx, customerId);
      if (customer === undefined) throw customerNotFound();
      const destination = await findDestination(tx, destinationId);
      if (destination === undefined) throw new ApiError("resource_not_found", "No destination with this ID.");
      if (customer.status === "archived") {
        throw new ApiError("customer_archived", "This customer is archived and gets no new deposit addresses.");
      }
      if (destination.status === "archived") {
        throw new ApiError("destination_archived", "This destination is archived and gives out no new addresses.");
      }
      if (destination.status === "allocation_paused") {
        throw new ApiError("destination_paused", "This destination is paused for new deposit addresses.");
      }
      const strategy = chooseStrategy(body.strategy, destination.kind);

      const key = { customerId, destinationId, strategy: strategy.id };
      const found = await findActiveDepositAddress(tx, key);
      if (found !== undefined) return existing(toDepositAddressResponse(found));

      const { value } = await allocateRoutingId(async (routingId) => {
        const encoded = strategy.encode(destination, routingId);
        const outcome = await insertDepositAddress(tx, {
          id: newUuid(),
          network: destination.network,
          orgId: principal.orgId,
          environment: principal.environment,
          customerId,
          destinationId,
          strategy: encoded.strategy,
          routingId: encoded.routingId,
          encodedAddress: encoded.encodedAddress,
          memoType: encoded.memoType,
          memoValue: encoded.memoValue,
          encodingVersion: encoded.encodingVersion,
        });
        return outcome.outcome === "routing_id_taken" ? { taken: true } : { taken: false, value: outcome };
      });
      const response = toDepositAddressResponse(value.address);
      // A concurrent request (with another key) created it first: same answer as if it had existed.
      return value.outcome === "created" ? response : existing(response);
    });
  }

  async list(
    principal: Principal,
    query: RouteInput<typeof listRoute>["query"],
  ): Promise<RouteOutput<typeof listRoute>> {
    const page = await this.database.tenantTx(principal, (tx) =>
      listDepositAddresses(tx, {
        limit: query.limit ?? DEFAULT_PAGE_SIZE,
        startingAfter: query.starting_after === undefined ? undefined : parsePublicId("addr", query.starting_after),
        customerId: query.customer === undefined ? undefined : parsePublicId("cus", query.customer),
        destinationId: query.destination === undefined ? undefined : parsePublicId("dst", query.destination),
        encodedAddress: query.address,
      }),
    );
    const data = page.addresses.map(toDepositAddressResponse);
    return {
      object: "list",
      data,
      has_more: page.hasMore,
      next_cursor: page.hasMore ? (data.at(-1)?.id ?? null) : null,
    };
  }

  async get(principal: Principal, id: string): Promise<DepositAddressResponse> {
    const address = await this.database.tenantTx(principal, (tx) => findDepositAddress(tx, id));
    if (address === undefined) throw new ApiError("resource_not_found", "No deposit address with this ID.");
    return toDepositAddressResponse(address);
  }

  async disable(principal: Principal, id: string, origin: RequestOrigin): Promise<DepositAddressResponse> {
    const result = await this.database.tenantTx(principal, async (tx) => {
      const outcome = await disableDepositAddress(tx, id, actorId(principal));
      if (outcome?.disabled === true) {
        // Only the first disable is an action; repeating it changes nothing and is not audited.
        await this.audit.record(tx, principal, origin, {
          action: "deposit_address.disabled",
          target: { type: "deposit_address", id },
          metadata: {
            customer: toPublicId("cus", outcome.address.customerId as Uuid),
            destination: toPublicId("dst", outcome.address.destinationId as Uuid),
            strategy: outcome.address.strategy,
            address: outcome.address.encodedAddress,
            routing_id: outcome.address.routingId.toString(),
          },
        });
      }
      return outcome;
    });
    if (result === undefined) throw new ApiError("resource_not_found", "No deposit address with this ID.");
    return toDepositAddressResponse(result.address);
  }
}
