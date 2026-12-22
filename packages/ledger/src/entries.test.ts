import { isDomainError, newUuid, type RawAmount, rawAmount } from "@centrava/core";
import { describe, expect, it } from "vitest";
import { accountKeyString, customerLiability, displayBalance, suspense, vaultHoldings } from "./accounts.js";
import {
  assertReverses,
  buildDepositCredit,
  buildDepositSuspense,
  buildInternalTransfer,
  buildManualAttribution,
  buildOutflow,
  buildOutflowClassification,
  buildReversal,
  buildTreasuryClassification,
} from "./entries.js";
import type { Actor, JournalEntry, JournalEntryDraft, Posting } from "./entry-types.js";
import { assertBalanced, type LedgerRule } from "./invariants.js";

const ASSET = newUuid();
const OTHER_ASSET = newUuid();
const D1 = newUuid();
const D2 = newUuid();
const ALICE = newUuid();
const OPERATOR: Actor = { type: "user", id: newUuid() };
const n = (value: bigint): RawAmount => rawAmount(value);

function expectRule(
  run: () => unknown,
  rule: LedgerRule | "positive_amount" | "reversible" | "reversal_negates",
): void {
  try {
    run();
  } catch (error) {
    expect(isDomainError(error, "invariant_violation")).toBe(true);
    expect((error as { details: { rule: string } }).details.rule).toBe(rule);
    return;
  }
  throw new Error(`expected rule ${rule} to be violated`);
}

const deposit = { depositId: newUuid(), destinationId: D1, assetId: ASSET, amount: n(100n), ledgerSeq: 10 };
const outflow = { outflowId: newUuid(), destinationId: D1, assetId: ASSET, amount: n(30n), ledgerSeq: 12 };

describe("entry builders follow the catalogue", () => {
  it("deposit_credit: +N vault, −N customer liability, written by the system", () => {
    const entry = buildDepositCredit({ ...deposit, customerId: ALICE });
    expect(entry).toEqual({
      type: "deposit_credit",
      source: { type: "deposit", id: deposit.depositId },
      ledgerSeq: 10,
      actor: { type: "system" },
      postings: [
        { account: vaultHoldings(D1), assetId: ASSET, amount: 100n },
        { account: customerLiability(ALICE), assetId: ASSET, amount: -100n },
      ],
    });
  });

  it.each<[string, JournalEntryDraft, [string, bigint][]]>([
    [
      "deposit_suspense",
      buildDepositSuspense(deposit),
      [
        [`vault_holdings:${D1}`, 100n],
        [`suspense:${D1}`, -100n],
      ],
    ],
    [
      "outflow_detected",
      buildOutflow(outflow),
      [
        [`unclassified_outflow:${D1}`, 30n],
        [`vault_holdings:${D1}`, -30n],
      ],
    ],
    [
      "internal_transfer",
      buildInternalTransfer({ ...outflow, toDestinationId: D2 }),
      [
        [`vault_holdings:${D2}`, 30n],
        [`vault_holdings:${D1}`, -30n],
      ],
    ],
    [
      "manual_attribution",
      buildManualAttribution({ ...deposit, customerId: ALICE, actor: OPERATOR, reason: "memo typo" }),
      [
        [`suspense:${D1}`, 100n],
        [`customer_liability:${ALICE}`, -100n],
      ],
    ],
    [
      "outflow_classification",
      buildOutflowClassification({ ...outflow, customerId: ALICE, actor: OPERATOR }),
      [
        [`customer_liability:${ALICE}`, 30n],
        [`unclassified_outflow:${D1}`, -30n],
      ],
    ],
    [
      "outflow_classification_treasury",
      buildTreasuryClassification({ ...outflow, actor: OPERATOR, reason: "sweep" }),
      [
        ["treasury_out", 30n],
        [`unclassified_outflow:${D1}`, -30n],
      ],
    ],
  ])("%s", (type, entry, legs) => {
    expect(entry.type).toBe(type);
    expect(entry.postings.map((p) => [accountKeyString(p.account), p.amount])).toEqual(legs);
  });

  it("internal transfers and outflows share the outflow as their source (one entry per outflow)", () => {
    expect(buildInternalTransfer({ ...outflow, toDestinationId: D2 }).source).toEqual(buildOutflow(outflow).source);
  });

  it("manual entries keep who did it, why and who approved", () => {
    const approver = newUuid();
    const entry = buildManualAttribution({
      ...deposit,
      customerId: ALICE,
      actor: OPERATOR,
      reason: "customer sent proof",
      approvedBy: approver,
      ledgerSeq: 99,
    });
    expect(entry).toMatchObject({
      actor: OPERATOR,
      reason: "customer sent proof",
      approvedBy: approver,
      ledgerSeq: 99,
    });
  });

  it.each([0n, -5n])("refuse amount %s", (amount) => {
    expectRule(() => buildDepositCredit({ ...deposit, amount: n(amount), customerId: ALICE }), "positive_amount");
  });

  it("refuse an internal transfer to the same destination", () => {
    expectRule(() => buildInternalTransfer({ ...outflow, toDestinationId: D1 }), "duplicate_account");
  });

  it("refuse a manual attribution without a reason", () => {
    expectRule(
      () => buildManualAttribution({ ...deposit, customerId: ALICE, actor: OPERATOR, reason: "  " }),
      "reason",
    );
  });
});

describe("assertBalanced", () => {
  const valid = buildDepositCredit({ ...deposit, customerId: ALICE });
  const withPostings = (postings: JournalEntryDraft["postings"]): JournalEntryDraft => ({ ...valid, postings });
  const [debitLeg, creditLeg] = valid.postings as [Posting, Posting];

  it.each<[string, JournalEntryDraft, LedgerRule]>([
    ["one posting", withPostings(valid.postings.slice(0, 1)), "posting_count"],
    ["no postings", withPostings([]), "posting_count"],
    ["sums to 1", withPostings([debitLeg, { ...creditLeg, amount: n(-99n) }]), "unbalanced"],
    ["balances only across assets", withPostings([debitLeg, { ...creditLeg, assetId: OTHER_ASSET }]), "unbalanced"],
    [
      "a zero posting",
      withPostings([...valid.postings, { account: suspense(D1), assetId: ASSET, amount: n(0n) }]),
      "zero_amount",
    ],
    [
      "an amount beyond i128",
      withPostings([
        { ...debitLeg, amount: (2n ** 127n) as RawAmount },
        { ...creditLeg, amount: -(2n ** 127n) as RawAmount },
      ]),
      "amount_range",
    ],
    [
      "the same account twice",
      withPostings([
        { account: vaultHoldings(D1), assetId: ASSET, amount: n(5n) },
        { account: vaultHoldings(D1), assetId: ASSET, amount: n(-5n) },
      ]),
      "duplicate_account",
    ],
    ["ledger 0", { ...valid, ledgerSeq: 0 }, "ledger_seq"],
    ["a fractional ledger", { ...valid, ledgerSeq: 1.5 }, "ledger_seq"],
    ["a ledger beyond int", { ...valid, ledgerSeq: 2 ** 31 }, "ledger_seq"],
    ["the wrong source type", { ...valid, source: { type: "outflow", id: newUuid() } }, "source"],
    [
      "a blank source type",
      { ...valid, type: "manual_attribution", reason: "x", source: { type: " ", id: newUuid() } },
      "source",
    ],
    ["a chain entry by a person", { ...valid, actor: OPERATOR }, "actor"],
    ["a chain entry with approval", { ...valid, approvedBy: newUuid() }, "actor"],
    ["a reversal target on a normal entry", { ...valid, reversesEntryId: newUuid() }, "reversal"],
  ])("refuses %s", (_name, draft, rule) => {
    expectRule(() => assertBalanced(draft), rule);
  });

  it("accepts entries in several assets when each asset balances on its own", () => {
    expect(() =>
      assertBalanced(
        withPostings([
          ...valid.postings,
          { account: vaultHoldings(D1), assetId: OTHER_ASSET, amount: n(7n) },
          { account: customerLiability(ALICE), assetId: OTHER_ASSET, amount: n(-7n) },
        ]),
      ),
    ).not.toThrow();
  });

  it("error messages name the rule and entry type, not secrets", () => {
    try {
      assertBalanced(withPostings([]));
    } catch (error) {
      expect((error as Error).message).toBe("deposit_credit entry: needs 2 to 32767 postings, has 0");
      expect((error as { details: unknown }).details).toEqual({ rule: "posting_count", entryType: "deposit_credit" });
    }
  });
});

describe("reversals", () => {
  const original: JournalEntry = {
    id: newUuid(),
    ...buildManualAttribution({ ...deposit, customerId: ALICE, actor: OPERATOR, reason: "wrong customer?" }),
  };
  const facts = { actor: OPERATOR, reason: "attributed to the wrong customer", ledgerSeq: 50 };

  it("are the exact negation of the original, in the same order", () => {
    const reversal = buildReversal(original, facts);
    expect(reversal).toMatchObject({
      type: "reversal",
      source: { type: "journal_entry", id: original.id },
      reversesEntryId: original.id,
      reason: facts.reason,
      ledgerSeq: 50,
    });
    expect(reversal.postings.map((p) => p.amount)).toEqual(original.postings.map((p) => -p.amount));
  });

  it("never apply to chain-derived entries or to other reversals", () => {
    const chain: JournalEntry = { id: newUuid(), ...buildDepositCredit({ ...deposit, customerId: ALICE }) };
    expectRule(() => buildReversal(chain, facts), "reversible");
    const reversal: JournalEntry = { id: newUuid(), ...buildReversal(original, facts) };
    expectRule(() => buildReversal(reversal, facts), "reversible");
  });

  it("need a reason", () => {
    expectRule(() => buildReversal(original, { ...facts, reason: "" }), "reason");
  });

  it("assertReverses catches a reversal that does not undo its original", () => {
    const reversal = buildReversal(original, facts);
    const other: JournalEntry = { ...original, id: newUuid() };
    expectRule(() => assertReverses(reversal, other), "reversal_negates");
    expectRule(
      () =>
        assertReverses(
          { ...reversal, postings: reversal.postings.map((p) => ({ ...p, amount: n(p.amount * 2n) })) },
          original,
        ),
      "reversal_negates",
    );
    expectRule(
      () => assertReverses({ ...reversal, postings: reversal.postings.slice(1) }, original),
      "reversal_negates",
    );
  });
});

describe("accounts", () => {
  it("display credit-normal balances as positive amounts owed", () => {
    expect(displayBalance("customer_liability", -70n)).toBe(70n);
    expect(displayBalance("suspense", -50n)).toBe(50n);
    expect(displayBalance("vault_holdings", 120n)).toBe(120n);
    expect(displayBalance("treasury_out", 30n)).toBe(30n);
  });

  it("key strings are distinct per account", () => {
    const keys = [
      vaultHoldings(D1),
      suspense(D1),
      vaultHoldings(D2),
      customerLiability(ALICE),
      { type: "treasury_out" as const },
    ];
    expect(new Set(keys.map(accountKeyString)).size).toBe(keys.length);
  });
});
