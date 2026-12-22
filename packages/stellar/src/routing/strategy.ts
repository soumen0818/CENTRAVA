// Routing strategies (ADR-0004, stellar-integration.md §3.1): how a customer's routing ID is shown
// to the payer.
//
//   stellar.muxed_contract  W… address (vault contract + ID)      MVP
//   stellar.muxed_account   M… address (account + ID)             beta
//   stellar.memo_id         G… address + MEMO_ID with the ID      beta
//
// Strategies only differ in encoding. Attribution is the same for all of them: the network reports
// every one as `to_muxed_id` on the base address (CAP-67, CAP-84), and we look up
// `(destination, routing_id)`. The output of `encode` maps one to one onto the `deposit_addresses`
// columns and satisfies `deposit_addresses_strategy_check`.
//
// Beta strategies are encoded and tested here but not offered to users until their end-to-end
// path (classic payments to G… accounts, fee events) is proven (plan P11, Beta).
import { DomainError } from "@centrava/core";
import { addressKind, encodeMuxedAccount, encodeMuxedContract } from "../strkey/muxed-address.js";
import { assertRoutingId } from "./routing-id.js";

export const ROUTING_STRATEGY_IDS = ["stellar.muxed_contract", "stellar.muxed_account", "stellar.memo_id"] as const;
export type RoutingStrategyId = (typeof ROUTING_STRATEGY_IDS)[number];

/** Same values as the `destination_kind` database enum. */
export type DestinationKind = "vault_contract" | "stellar_account";

/** The part of a destination a strategy needs: its kind and base address (C… or G…). */
export interface RoutingDestination {
  readonly kind: DestinationKind;
  readonly address: string;
}

/** A deposit address ready to store: the fields of a `deposit_addresses` row that encoding sets. */
export interface EncodedDepositAddress {
  readonly strategy: RoutingStrategyId;
  readonly routingId: bigint;
  /** What the payer sends to: W…, M…, or G… (then the memo is required). */
  readonly encodedAddress: string;
  readonly memoType: "id" | null;
  /** The routing ID as a decimal string, for the memo strategy only. */
  readonly memoValue: string | null;
  readonly encodingVersion: number;
}

export interface RoutingStrategy {
  readonly id: RoutingStrategyId;
  /** "mvp": offered now. "beta": encoded and tested, not offered yet. */
  readonly stage: "mvp" | "beta";
  /** Bumped when the encoding rules change; stored on every address so old ones still decode. */
  readonly encodingVersion: number;
  readonly destinationKind: DestinationKind;
  /** True when this strategy can give out addresses on `destination`. */
  supportsDestination(destination: RoutingDestination): boolean;
  /** The payer-facing address for `routingId` on `destination`. Throws on bad input. */
  encode(destination: RoutingDestination, routingId: bigint): EncodedDepositAddress;
}

interface StrategySpec {
  readonly id: RoutingStrategyId;
  readonly stage: "mvp" | "beta";
  readonly encodingVersion: number;
  readonly destinationKind: DestinationKind;
  /** The kind the destination's base address must have. */
  readonly baseKind: "contract" | "account";
  /** Used in the refusal message. */
  readonly expected: string;
  /** Builds the payer-facing fields from a checked base address and routing ID. */
  readonly build: (
    base: string,
    routingId: bigint,
  ) => Pick<EncodedDepositAddress, "encodedAddress" | "memoType" | "memoValue">;
}

// Strategies are plain frozen objects built from closures (no `this`), so a method still works
// when it is passed around on its own.
function defineStrategy(spec: StrategySpec): RoutingStrategy {
  const supportsDestination = (d: RoutingDestination): boolean =>
    d.kind === spec.destinationKind && addressKind(d.address) === spec.baseKind;
  return Object.freeze({
    id: spec.id,
    stage: spec.stage,
    encodingVersion: spec.encodingVersion,
    destinationKind: spec.destinationKind,
    supportsDestination,
    encode(destination: RoutingDestination, routingId: bigint): EncodedDepositAddress {
      if (!supportsDestination(destination)) {
        throw new DomainError("validation_failed", `${spec.id} needs ${spec.expected}`, {
          details: { field: "destination", reason: "unsupported_destination", strategy: spec.id },
        });
      }
      assertRoutingId(routingId);
      return {
        strategy: spec.id,
        routingId,
        ...spec.build(destination.address, routingId),
        encodingVersion: spec.encodingVersion,
      };
    },
  });
}

/** W… addresses on a vault contract (CAP-84). The MVP strategy. */
export const muxedContractStrategy = defineStrategy({
  id: "stellar.muxed_contract",
  stage: "mvp",
  encodingVersion: 1,
  destinationKind: "vault_contract",
  baseKind: "contract",
  expected: "a vault_contract destination with a C… address",
  build: (base, routingId) => ({
    encodedAddress: encodeMuxedContract(base, routingId),
    memoType: null,
    memoValue: null,
  }),
});

/** M… addresses on a Stellar account. Beta. */
export const muxedAccountStrategy = defineStrategy({
  id: "stellar.muxed_account",
  stage: "beta",
  encodingVersion: 1,
  destinationKind: "stellar_account",
  baseKind: "account",
  expected: "a stellar_account destination with a G… address",
  build: (base, routingId) => ({
    encodedAddress: encodeMuxedAccount(base, routingId),
    memoType: null,
    memoValue: null,
  }),
});

/** The plain G… account plus a MEMO_ID holding the routing ID. Beta. */
export const memoIdStrategy = defineStrategy({
  id: "stellar.memo_id",
  stage: "beta",
  encodingVersion: 1,
  destinationKind: "stellar_account",
  baseKind: "account",
  expected: "a stellar_account destination with a G… address",
  build: (base, routingId) => ({
    encodedAddress: base,
    memoType: "id",
    memoValue: routingId.toString(),
  }),
});

const STRATEGIES: Readonly<Record<RoutingStrategyId, RoutingStrategy>> = {
  "stellar.muxed_contract": muxedContractStrategy,
  "stellar.muxed_account": muxedAccountStrategy,
  "stellar.memo_id": memoIdStrategy,
};

/** The strategy with this ID. Throws on an unknown ID (for example a value read from outside). */
export function routingStrategy(id: RoutingStrategyId): RoutingStrategy {
  const strategy = Object.hasOwn(STRATEGIES, id) ? STRATEGIES[id] : undefined;
  if (strategy === undefined) {
    throw new DomainError("validation_failed", "unknown routing strategy", {
      details: { field: "strategy", reason: "unknown_strategy" },
    });
  }
  return strategy;
}

/** Strategies that may give out addresses now: the MVP ones, plus beta ones only when asked. */
export function availableStrategies(options: { includeBeta?: boolean } = {}): readonly RoutingStrategy[] {
  return ROUTING_STRATEGY_IDS.map((id) => STRATEGIES[id]).filter(
    (s) => s.stage === "mvp" || options.includeBeta === true,
  );
}
