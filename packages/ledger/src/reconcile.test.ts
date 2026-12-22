import { isDomainError, newUuid, type RawAmount, rawAmount } from "@centrava/core";
import { describe, expect, it } from "vitest";
import { customerLiability, displayBalance, suspense, unclassifiedOutflow, vaultHoldings } from "./accounts.js";
import { balanceOf, linesOf, type PostedLine, totalsByType, ZERO_TOTALS } from "./balances.js";
import {
  buildDepositCredit,
  buildDepositSuspense,
  buildManualAttribution,
  buildOutflow,
  buildOutflowClassification,
} from "./entries.js";
import type { Actor } from "./entry-types.js";
import { type ReconcileInput, reconcile, type SanityInputs } from "./reconcile.js";

const USDC = newUuid();
const VAULT = newUuid();
const ALICE = newUuid();
const BOB = newUuid();
const OPS: Actor = { type: "user", id: newUuid() };
const n = (value: bigint): RawAmount => rawAmount(value);
const DAY = 86_400_000;
const NOW = new Date("2026-12-22T12:00:00Z");

const calmSanity: SanityInputs = {
  now: NOW,
  customersWithDebitBalance: 0,
  oldestSuspenseAt: null,
  oldestUnclassifiedOutflowAt: null,
  maxSuspenseAgeMs: 7 * DAY,
  maxUnclassifiedOutflowAgeMs: 7 * DAY,
};

describe("the worked example (ledger-and-reconciliation.md §3)", () => {
  const unknownDeposit = newUuid();
  const withdrawal = newUuid();
  const entries = [
    buildDepositCredit({
      depositId: newUuid(),
      destinationId: VAULT,
      customerId: ALICE,
      assetId: USDC,
      amount: n(100n),
      ledgerSeq: 1,
    }),
    buildDepositSuspense({
      depositId: unknownDeposit,
      destinationId: VAULT,
      assetId: USDC,
      amount: n(50n),
      ledgerSeq: 2,
    }),
    buildOutflow({ outflowId: withdrawal, destinationId: VAULT, assetId: USDC, amount: n(30n), ledgerSeq: 3 }),
    buildManualAttribution({
      depositId: unknownDeposit,
      destinationId: VAULT,
      customerId: BOB,
      assetId: USDC,
      amount: n(50n),
      actor: OPS,
      reason: "bob sent the transaction hash",
      ledgerSeq: 4,
    }),
    buildOutflowClassification({
      outflowId: withdrawal,
      destinationId: VAULT,
      customerId: ALICE,
      assetId: USDC,
      amount: n(30n),
      actor: OPS,
      ledgerSeq: 5,
    }),
  ];
  const lines: PostedLine[] = entries.flatMap(linesOf);
  const balance = (account: Parameters<typeof balanceOf>[1], asOf?: number) => balanceOf(lines, account, USDC, asOf);

  it("reproduces the balances exactly", () => {
    expect(balance(vaultHoldings(VAULT))).toBe(120n);
    expect(balance(customerLiability(ALICE))).toBe(-70n);
    expect(balance(customerLiability(BOB))).toBe(-50n);
    expect(balance(suspense(VAULT))).toBe(0n);
    expect(balance(unclassifiedOutflow(VAULT))).toBe(0n);
    expect(lines.reduce((sum, line) => sum + line.amount, 0n)).toBe(0n);
    expect(displayBalance("customer_liability", balance(customerLiability(ALICE)))).toBe(70n);
  });

  it("reads balances as of an earlier ledger", () => {
    expect(balance(customerLiability(ALICE), 3)).toBe(-100n);
    expect(balance(suspense(VAULT), 3)).toBe(-50n);
    expect(balance(unclassifiedOutflow(VAULT), 3)).toBe(30n);
    expect(balance(vaultHoldings(VAULT), 0)).toBe(0n);
  });

  it.each([3, 5])("reconciles as matched against the on-chain 120 at ledger %i", (snapshotLedger) => {
    const result = reconcile({
      assetId: USDC,
      snapshotLedger,
      destinations: [
        {
          destinationId: VAULT,
          onchainBalance: 120n,
          vaultBalance: balance(vaultHoldings(VAULT), snapshotLedger),
          suspenseBalance: balance(suspense(VAULT), snapshotLedger),
          unclassifiedOutflowBalance: balance(unclassifiedOutflow(VAULT), snapshotLedger),
        },
      ],
      totals: totalsByType(lines, USDC, snapshotLedger),
      sanity: calmSanity,
    });
    expect(result).toMatchObject({ status: "matched", identityOk: true, identityImbalance: 0n, flags: [] });
    expect(result.destinations).toEqual([
      { destinationId: VAULT, onchainBalance: 120n, vaultBalance: 120n, diff: 0n, status: "matched", flags: [] },
    ]);
  });
});

describe("reconcile", () => {
  const D1 = newUuid();
  const D2 = newUuid();
  const destination = (destinationId: typeof D1, onchain: bigint, vault: bigint) => ({
    destinationId,
    onchainBalance: onchain,
    vaultBalance: vault,
    suspenseBalance: 0n,
    unclassifiedOutflowBalance: 0n,
  });
  const base: ReconcileInput = {
    assetId: USDC,
    snapshotLedger: 10,
    destinations: [destination(D1, 100n, 100n), destination(D2, 60n, 60n)],
    // Alice paid into both vaults: no single vault equals her liability, but the asset balances.
    totals: { ...ZERO_TOTALS, vault_holdings: 160n, customer_liability: -160n },
    sanity: calmSanity,
  };

  it("checks the identity per asset, so several destinations sharing customers match", () => {
    expect(reconcile(base)).toMatchObject({ status: "matched", identityOk: true });
  });

  it("R1: a missed event shows as a negative diff on that destination only", () => {
    const result = reconcile({ ...base, destinations: [destination(D1, 100n, 150n), destination(D2, 60n, 60n)] });
    expect(result.status).toBe("discrepancy");
    expect(result.destinations.map((d) => [d.diff, d.status])).toEqual([
      [-50n, "discrepancy"],
      [0n, "matched"],
    ]);
    expect(result.identityOk).toBe(true);
  });

  it("R2: a broken identity is a discrepancy even when every vault matches the chain", () => {
    const result = reconcile({ ...base, totals: { ...base.totals, suspense: -1n } });
    expect(result).toMatchObject({ status: "discrepancy", identityOk: false, identityImbalance: -1n });
    expect(result.destinations.every((d) => d.status === "matched")).toBe(true);
  });

  it("R3: sanity problems raise flags but do not change the status", () => {
    const result = reconcile({
      ...base,
      destinations: [
        { ...destination(D1, 100n, 100n), suspenseBalance: 5n, unclassifiedOutflowBalance: -5n },
        destination(D2, 60n, 60n),
      ],
      sanity: {
        ...calmSanity,
        customersWithDebitBalance: 2,
        oldestSuspenseAt: new Date(NOW.getTime() - 8 * DAY),
        oldestUnclassifiedOutflowAt: new Date(NOW.getTime() - 8 * DAY),
      },
    });
    expect(result.status).toBe("matched");
    expect(result.flags).toEqual(["customer_debit_balance", "suspense_aged", "unclassified_outflow_aged"]);
    expect(result.destinations[0]?.flags).toEqual(["suspense_debit_balance", "unclassified_outflow_credit_balance"]);
  });

  it("R3: items younger than the limit are not flagged", () => {
    const sanity = { ...calmSanity, oldestSuspenseAt: new Date(NOW.getTime() - 7 * DAY) };
    expect(reconcile({ ...base, sanity }).flags).toEqual([]);
  });

  it.each<[string, Partial<ReconcileInput>]>([
    ["ledger 0", { snapshotLedger: 0 }],
    ["no destinations", { destinations: [] }],
    ["a destination twice", { destinations: [destination(D1, 1n, 1n), destination(D1, 1n, 1n)] }],
    ["a negative on-chain balance", { destinations: [destination(D1, -1n, -1n)] }],
    ["a fractional count", { sanity: { ...calmSanity, customersWithDebitBalance: 0.5 } }],
    ["a zero age limit", { sanity: { ...calmSanity, maxSuspenseAgeMs: 0 } }],
    ["a missing age limit", { sanity: { ...calmSanity, maxUnclassifiedOutflowAgeMs: Number.NaN } }],
  ])("refuses %s", (_name, override) => {
    expect(() => reconcile({ ...base, ...override })).toThrow(
      expect.objectContaining({ code: "invariant_violation" }) as unknown as Error,
    );
    try {
      reconcile({ ...base, ...override });
    } catch (error) {
      expect(isDomainError(error, "invariant_violation")).toBe(true);
    }
  });
});
