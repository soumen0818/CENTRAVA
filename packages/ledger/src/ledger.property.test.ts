// Property tests (testing-strategy.md): random sequences of chain events, applied to an independent
// model of the chain, must always produce balanced entries, a ledger whose accounts sum to zero
// per asset, and a reconciliation that matches the chain.
import { newUuid, type RawAmount, rawAmount, type Uuid } from "@centrava/core";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { accountScopeString, suspense, unclassifiedOutflow, vaultHoldings } from "./accounts.js";
import { balancesOf, linesOf, type PostedLine, totalsByType } from "./balances.js";
import { buildDepositCredit, buildDepositSuspense, buildInternalTransfer, buildOutflow } from "./entries.js";
import type { JournalEntryDraft } from "./entry-types.js";
import { assertBalanced } from "./invariants.js";
import { reconcile } from "./reconcile.js";

const ASSETS = [newUuid(), newUuid()] as const;
const DESTINATIONS = [newUuid(), newUuid(), newUuid()] as const;
const CUSTOMERS = [newUuid(), newUuid(), newUuid(), newUuid()] as const;

type ChainEvent =
  | { kind: "deposit"; asset: number; to: number; customer: number | null; amount: bigint }
  | { kind: "outflow"; asset: number; from: number; share: number }
  | { kind: "transfer"; asset: number; from: number; to: number; share: number };

const amount = fc.bigInt({ min: 1n, max: 10n ** 30n });
const index = (length: number) => fc.integer({ min: 0, max: length - 1 });
const share = fc.integer({ min: 1, max: 100 });

const chainEvent: fc.Arbitrary<ChainEvent> = fc.oneof(
  fc.record({
    kind: fc.constant("deposit" as const),
    asset: index(ASSETS.length),
    to: index(DESTINATIONS.length),
    customer: fc.option(index(CUSTOMERS.length), { nil: null }),
    amount,
  }),
  fc.record({
    kind: fc.constant("outflow" as const),
    asset: index(ASSETS.length),
    from: index(DESTINATIONS.length),
    share,
  }),
  fc.record({
    kind: fc.constant("transfer" as const),
    asset: index(ASSETS.length),
    from: index(DESTINATIONS.length),
    to: index(DESTINATIONS.length),
    share,
  }),
);

const at = <T>(list: readonly T[], i: number): T => list[i] as T;

/** Applies events to a simple model of on-chain balances and builds the ledger entries for them. */
function simulate(events: readonly ChainEvent[]) {
  const chain = new Map<string, bigint>();
  const key = (asset: Uuid, destination: Uuid) => `${asset}/${destination}`;
  const get = (asset: Uuid, destination: Uuid) => chain.get(key(asset, destination)) ?? 0n;
  const add = (asset: Uuid, destination: Uuid, delta: bigint) =>
    chain.set(key(asset, destination), get(asset, destination) + delta);
  const entries: JournalEntryDraft[] = [];

  events.forEach((event, i) => {
    const ledgerSeq = i + 1;
    const assetId = at(ASSETS, event.asset);
    if (event.kind === "deposit") {
      const destinationId = at(DESTINATIONS, event.to);
      const facts = { depositId: newUuid(), destinationId, assetId, amount: rawAmount(event.amount), ledgerSeq };
      entries.push(
        event.customer === null
          ? buildDepositSuspense(facts)
          : buildDepositCredit({ ...facts, customerId: at(CUSTOMERS, event.customer) }),
      );
      add(assetId, destinationId, event.amount);
      return;
    }
    const from = at(DESTINATIONS, event.from);
    // The chain never lets a balance go negative: move a share of what is there.
    const moved = (get(assetId, from) * BigInt(event.share)) / 100n;
    if (moved === 0n) return;
    const facts = { outflowId: newUuid(), destinationId: from, assetId, amount: rawAmount(moved), ledgerSeq };
    add(assetId, from, -moved);
    if (event.kind === "transfer" && event.to !== event.from) {
      const to = at(DESTINATIONS, event.to);
      entries.push(buildInternalTransfer({ ...facts, toDestinationId: to }));
      add(assetId, to, moved);
    } else {
      entries.push(buildOutflow(facts));
    }
  });
  return { entries, onchain: get };
}

function reconcileAll(
  lines: PostedLine[],
  onchain: (asset: Uuid, destination: Uuid) => bigint,
  snapshotLedger: number,
) {
  const balances = balancesOf(lines);
  const balance = (account: Parameters<typeof accountScopeString>[0], assetId: Uuid) =>
    balances.get(accountScopeString(account, assetId)) ?? 0n;
  return ASSETS.map((assetId) =>
    reconcile({
      assetId,
      snapshotLedger,
      destinations: DESTINATIONS.map((destinationId) => ({
        destinationId,
        onchainBalance: onchain(assetId, destinationId),
        vaultBalance: balance(vaultHoldings(destinationId), assetId),
        suspenseBalance: balance(suspense(destinationId), assetId),
        unclassifiedOutflowBalance: balance(unclassifiedOutflow(destinationId), assetId),
      })),
      totals: totalsByType(lines, assetId),
      sanity: {
        now: new Date(0),
        customersWithDebitBalance: 0,
        oldestSuspenseAt: null,
        oldestUnclassifiedOutflowAt: null,
        maxSuspenseAgeMs: 1,
        maxUnclassifiedOutflowAgeMs: 1,
      },
    }),
  );
}

describe("ledger invariants under random chain events", () => {
  it("every entry balances, all accounts sum to zero per asset, and reconciliation matches the chain", () => {
    fc.assert(
      fc.property(fc.array(chainEvent, { minLength: 1, maxLength: 60 }), (events) => {
        const { entries, onchain } = simulate(events);
        for (const entry of entries) assertBalanced(entry);
        const lines = entries.flatMap(linesOf);
        for (const assetId of ASSETS) {
          const sum = lines.filter((line) => line.assetId === assetId).reduce((total, line) => total + line.amount, 0n);
          expect(sum).toBe(0n);
        }
        for (const result of reconcileAll(lines, onchain, events.length)) {
          expect(result.identityOk).toBe(true);
          expect(result.status).toBe("matched");
        }
      }),
    );
  });

  it("a missed or duplicated event is always caught by R1", () => {
    fc.assert(
      fc.property(
        fc.array(chainEvent, { minLength: 1, maxLength: 40 }),
        fc.nat(),
        fc.boolean(),
        (events, pick, duplicate) => {
          const { entries, onchain } = simulate(events);
          fc.pre(entries.length > 0);
          const i = pick % entries.length;
          const tampered = duplicate ? [...entries, at(entries, i)] : entries.filter((_, j) => j !== i);
          const results = reconcileAll(tampered.flatMap(linesOf), onchain, events.length);
          expect(results.some((result) => result.status === "discrepancy")).toBe(true);
          // Every entry still balances, so R2 holds: R1 is what catches chain mismatches.
          expect(results.every((result) => result.identityOk)).toBe(true);
        },
      ),
    );
  });

  it("any change to one posting's amount is refused", () => {
    fc.assert(
      fc.property(fc.array(chainEvent, { minLength: 1, maxLength: 20 }), fc.nat(), amount, (events, pick, delta) => {
        const { entries } = simulate(events);
        fc.pre(entries.length > 0);
        const entry = at(entries, pick % entries.length);
        const [first, ...rest] = entry.postings;
        if (first === undefined) throw new Error("entry without postings");
        const tampered = { ...entry, postings: [{ ...first, amount: (first.amount + delta) as RawAmount }, ...rest] };
        expect(() => assertBalanced(tampered)).toThrow(/sum to|amount 0/);
      }),
    );
  });
});
