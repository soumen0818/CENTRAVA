import { DomainError } from "@centrava/core";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  MUXED_ACCOUNT_FIXTURES,
  MUXED_CONTRACT_FIXTURES,
  TESTNET_ACCOUNT,
  TESTNET_VAULT,
} from "../../test/fixtures/muxed-addresses.js";
import { decodeMuxedAccount, decodeMuxedContract, parseU64 } from "../strkey/muxed-address.js";
import { ROUTING_ID_MAX } from "./routing-id.js";
import {
  availableStrategies,
  type EncodedDepositAddress,
  memoIdStrategy,
  muxedAccountStrategy,
  muxedContractStrategy,
  ROUTING_STRATEGY_IDS,
  type RoutingDestination,
  type RoutingStrategyId,
  routingStrategy,
} from "./strategy.js";

const VAULT: RoutingDestination = { kind: "vault_contract", address: TESTNET_VAULT };
const ACCOUNT: RoutingDestination = { kind: "stellar_account", address: TESTNET_ACCOUNT };
const W_1001 = MUXED_CONTRACT_FIXTURES.find((f) => f.id === 1001n)?.address ?? "";
const M_1001 = MUXED_ACCOUNT_FIXTURES.find((f) => f.id === 1001n)?.address ?? "";

/**
 * The same rules as the database's `deposit_addresses_strategy_check`,
 * `deposit_addresses_routing_id_check` and `deposit_addresses_encoding_version_check`
 * (packages/db/src/schema/customers.ts). Keep the two in step.
 */
function satisfiesDepositAddressChecks(row: EncodedDepositAddress): boolean {
  if (row.routingId < 1n || row.routingId > 9223372036854775807n || row.encodingVersion < 1) return false;
  switch (row.strategy) {
    case "stellar.muxed_contract":
      return /^W[A-Z2-7]{68}$/.test(row.encodedAddress) && row.memoType === null && row.memoValue === null;
    case "stellar.muxed_account":
      return /^M[A-Z2-7]{68}$/.test(row.encodedAddress) && row.memoType === null && row.memoValue === null;
    case "stellar.memo_id":
      return (
        /^G[A-Z2-7]{55}$/.test(row.encodedAddress) &&
        row.memoType === "id" &&
        row.memoValue === row.routingId.toString()
      );
  }
}

function refusal(fn: () => unknown, reason: string): DomainError {
  try {
    fn();
  } catch (error) {
    expect(error).toBeInstanceOf(DomainError);
    expect((error as DomainError).code).toBe("validation_failed");
    expect((error as DomainError).details["reason"]).toBe(reason);
    return error as DomainError;
  }
  throw new Error("expected a refusal");
}

describe("muxed contract strategy (MVP)", () => {
  it("encodes the golden W address for a vault", () => {
    expect(muxedContractStrategy.encode(VAULT, 1001n)).toEqual({
      strategy: "stellar.muxed_contract",
      routingId: 1001n,
      encodedAddress: W_1001,
      memoType: null,
      memoValue: null,
      encodingVersion: 1,
    });
  });

  it("supports only vault_contract destinations with a C… address", () => {
    expect(muxedContractStrategy.supportsDestination(VAULT)).toBe(true);
    expect(muxedContractStrategy.supportsDestination(ACCOUNT)).toBe(false);
    expect(muxedContractStrategy.supportsDestination({ kind: "vault_contract", address: TESTNET_ACCOUNT })).toBe(false);
    expect(muxedContractStrategy.supportsDestination({ kind: "vault_contract", address: W_1001 })).toBe(false);
    expect(muxedContractStrategy.supportsDestination({ kind: "vault_contract", address: "" })).toBe(false);
  });
});

describe("beta strategies", () => {
  it("M: encodes the golden M address for an account", () => {
    expect(muxedAccountStrategy.encode(ACCOUNT, 1001n)).toMatchObject({
      strategy: "stellar.muxed_account",
      encodedAddress: M_1001,
      memoType: null,
      memoValue: null,
    });
  });

  it("memo: gives the plain account plus the ID as a MEMO_ID decimal string", () => {
    const id = 2n ** 53n + 1n;
    expect(memoIdStrategy.encode(ACCOUNT, id)).toEqual({
      strategy: "stellar.memo_id",
      routingId: id,
      encodedAddress: TESTNET_ACCOUNT,
      memoType: "id",
      memoValue: "9007199254740993",
      encodingVersion: 1,
    });
  });

  it("support only stellar_account destinations with a G… address", () => {
    for (const strategy of [muxedAccountStrategy, memoIdStrategy]) {
      expect(strategy.supportsDestination(ACCOUNT)).toBe(true);
      expect(strategy.supportsDestination(VAULT)).toBe(false);
      expect(strategy.supportsDestination({ kind: "stellar_account", address: TESTNET_VAULT })).toBe(false);
      expect(strategy.supportsDestination({ kind: "stellar_account", address: M_1001 })).toBe(false);
    }
  });
});

describe("every strategy", () => {
  const strategies = ROUTING_STRATEGY_IDS.map((id) => routingStrategy(id));
  const destinationFor = (id: RoutingStrategyId) => (id === "stellar.muxed_contract" ? VAULT : ACCOUNT);
  const allocatable = fc.bigInt({ min: 1n, max: ROUTING_ID_MAX });

  it("produces rows the deposit_addresses CHECK constraints accept, for any allocatable ID", () => {
    fc.assert(
      fc.property(fc.constantFrom(...strategies), allocatable, (strategy, id) => {
        const row = strategy.encode(destinationFor(strategy.id), id);
        expect(satisfiesDepositAddressChecks(row)).toBe(true);
        expect(row.strategy).toBe(strategy.id);
        expect(row.routingId).toBe(id);
      }),
    );
  });

  it("encodes an address that decodes back to the destination and the same ID", () => {
    fc.assert(
      fc.property(fc.constantFrom(...strategies), allocatable, (strategy, id) => {
        const destination = destinationFor(strategy.id);
        const row = strategy.encode(destination, id);
        const decoded =
          strategy.id === "stellar.muxed_contract"
            ? {
                base: decodeMuxedContract(row.encodedAddress).contractId,
                id: decodeMuxedContract(row.encodedAddress).id,
              }
            : strategy.id === "stellar.muxed_account"
              ? {
                  base: decodeMuxedAccount(row.encodedAddress).accountId,
                  id: decodeMuxedAccount(row.encodedAddress).id,
                }
              : { base: row.encodedAddress, id: parseU64(row.memoValue ?? "") };
        expect(decoded).toEqual({ base: destination.address, id });
      }),
    );
  });

  it.each(strategies)("$id refuses IDs outside [1, 2^63-1] and non-bigint IDs", (strategy) => {
    const destination = destinationFor(strategy.id);
    for (const id of [0n, -1n, ROUTING_ID_MAX + 1n, 2n ** 64n - 1n]) {
      refusal(() => strategy.encode(destination, id), "id_out_of_range");
    }
    for (const id of [1001, "1001"]) {
      refusal(() => strategy.encode(destination, id as unknown as bigint), "id_not_bigint");
    }
  });

  it.each(strategies)("$id refuses a destination it does not support, naming the strategy", (strategy) => {
    const wrong = strategy.id === "stellar.muxed_contract" ? ACCOUNT : VAULT;
    const error = refusal(() => strategy.encode(wrong, 1001n), "unsupported_destination");
    expect(error.details["strategy"]).toBe(strategy.id);
    expect(error.message).not.toContain(wrong.address);
  });

  it.each(strategies)("$id works when its methods are passed around on their own", (strategy) => {
    const { encode, supportsDestination } = strategy;
    const destination = destinationFor(strategy.id);
    expect(supportsDestination(destination)).toBe(true);
    expect(encode(destination, 42n).routingId).toBe(42n);
  });

  it.each(strategies)("$id cannot be modified at runtime", (strategy) => {
    expect(Object.isFrozen(strategy)).toBe(true);
    expect(() => {
      (strategy as { stage: string }).stage = "mvp";
    }).toThrow(TypeError);
  });
});

describe("registry", () => {
  it("returns each strategy by its ID", () => {
    expect(routingStrategy("stellar.muxed_contract")).toBe(muxedContractStrategy);
    expect(routingStrategy("stellar.muxed_account")).toBe(muxedAccountStrategy);
    expect(routingStrategy("stellar.memo_id")).toBe(memoIdStrategy);
  });

  it("refuses unknown IDs, including inherited object keys", () => {
    for (const id of ["stellar.unknown", "", "__proto__", "toString", "constructor"]) {
      refusal(() => routingStrategy(id as RoutingStrategyId), "unknown_strategy");
    }
  });

  it("matches the routing_strategy database enum", () => {
    expect([...ROUTING_STRATEGY_IDS]).toEqual(["stellar.muxed_contract", "stellar.muxed_account", "stellar.memo_id"]);
  });

  it("offers only the MVP strategy unless beta is asked for", () => {
    expect(availableStrategies().map((s) => s.id)).toEqual(["stellar.muxed_contract"]);
    expect(availableStrategies({ includeBeta: false }).map((s) => s.id)).toEqual(["stellar.muxed_contract"]);
    expect(availableStrategies({ includeBeta: true }).map((s) => s.id)).toEqual([...ROUTING_STRATEGY_IDS]);
  });
});
