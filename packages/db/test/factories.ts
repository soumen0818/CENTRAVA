// Typed row factories for tests (testing-strategy.md §5). Each returns a complete, valid row for one
// table; pass overrides to make it wrong on purpose. Nothing here touches the database: helpers
// that insert live in test/support. The values are fakes with the right shape (the database checks
// shapes, not checksums) and must never be mistaken for real chain data.
import { newUuid, rawAmount } from "@centrava/core";
import * as schema from "../src/schema/index.js";
import type { TenantPrincipal } from "../src/tenant.js";

const { chainEvents, customers, depositAddresses, deposits, destinations, outflows } = schema;

type Insert<T extends { $inferInsert: unknown }> = Partial<T["$inferInsert"]>;

const BASE32 = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
let counter = 0;
/** A distinct string with a Stellar address's shape. The database checks shape, not checksums. */
export function fakeAddress(prefix: "C" | "G" | "W" | "M"): string {
  counter += 1;
  let n = counter;
  let suffix = "";
  while (n > 0) {
    suffix = BASE32.charAt(n % 32) + suffix;
    n = Math.floor(n / 32);
  }
  return prefix + suffix.padStart(prefix === "C" || prefix === "G" ? 55 : 68, "A");
}

export function destinationRow(principal: TenantPrincipal, overrides: Insert<typeof destinations> = {}) {
  return {
    id: newUuid(),
    ...principal,
    network: principal.environment === "mainnet" ? "stellar:mainnet" : "stellar:testnet",
    kind: "vault_contract",
    address: fakeAddress("C"),
    label: "Vault",
    ...overrides,
  } satisfies typeof destinations.$inferInsert;
}

export function customerRow(principal: TenantPrincipal, overrides: Insert<typeof customers> = {}) {
  const id = newUuid();
  return { id, ...principal, externalRef: `ref-${id}`, ...overrides } satisfies typeof customers.$inferInsert;
}

let nextRoutingId = 1000n;
export function addressRow(
  principal: TenantPrincipal,
  customerId: string,
  destinationId: string,
  overrides: Insert<typeof depositAddresses> = {},
) {
  nextRoutingId += 1n;
  return {
    id: newUuid(),
    ...principal,
    customerId,
    destinationId,
    strategy: "stellar.muxed_contract",
    routingId: nextRoutingId,
    encodedAddress: fakeAddress("W"),
    encodingVersion: 1,
    ...overrides,
  } satisfies typeof depositAddresses.$inferInsert;
}

let sequence = 0;
/** A raw `transfer` event on testnet, in a fresh ledger with a fresh transaction hash. */
export function chainEventRow(streamId: string, overrides: Insert<typeof chainEvents> = {}) {
  sequence += 1;
  return {
    id: newUuid(),
    network: "stellar:testnet",
    streamId,
    eventId: `${String(sequence).padStart(19, "0")}-0000000000`,
    ledger: 100 + sequence,
    ledgerClosedAt: new Date("2026-12-15T18:49:38.123Z"),
    txHash: sequence.toString(16).padStart(64, "0"),
    operationIndex: 0,
    eventIndex: 0,
    contractId: fakeAddress("C"),
    eventType: "contract",
    topicsXdr: ["AAAADwAAAAh0cmFuc2Zlcg=="],
    valueXdr: "AAAACgAAAAAAAAAAAAAAAAAAAAE=",
    ...overrides,
  } satisfies typeof chainEvents.$inferInsert;
}

export type ChainEventRow = ReturnType<typeof chainEventRow>;

/** What a deposit or outflow needs besides its event: where it went, in which asset, which entry. */
export interface MovementContext {
  readonly destination: { readonly id: string; readonly address: string };
  readonly assetId: string;
  /** The journal entry it is posted with (deposits and outflows always have one, or failed). */
  readonly journalEntryId: string;
}

function movementRow(tenant: TenantPrincipal, event: ChainEventRow, context: MovementContext) {
  return {
    id: newUuid(),
    ...tenant,
    network: event.network,
    destinationId: context.destination.id,
    chainEventId: event.id,
    txHash: event.txHash,
    operationIndex: event.operationIndex,
    eventIndex: event.eventIndex,
    ledgerSeq: event.ledger,
    ledgerClosedAt: event.ledgerClosedAt,
    assetId: context.assetId,
    amount: rawAmount(10_000_000n),
    chainStatus: "confirmed",
    postingStatus: "posted",
    journalEntryId: context.journalEntryId,
    decoderVersion: 1,
  } as const;
}

/** A deposit credited to a customer's deposit address. */
export function depositRow(
  tenant: TenantPrincipal,
  event: ChainEventRow,
  context: MovementContext & {
    readonly address: { readonly id: string; readonly customerId: string; readonly routingId: bigint };
  },
  overrides: Insert<typeof deposits> = {},
) {
  return {
    ...movementRow(tenant, event, context),
    depositAddressId: context.address.id,
    customerId: context.address.customerId,
    fromAddress: fakeAddress("G"),
    toAddress: context.destination.address,
    routingKind: "u64",
    routingValue: context.address.routingId.toString(),
    attributionStatus: "attributed",
    ...overrides,
  } satisfies typeof deposits.$inferInsert;
}

export function outflowRow(
  tenant: TenantPrincipal,
  event: ChainEventRow,
  context: MovementContext,
  overrides: Insert<typeof outflows> = {},
) {
  return {
    ...movementRow(tenant, event, context),
    kind: "transfer",
    fromAddress: context.destination.address,
    toAddress: fakeAddress("G"),
    ...overrides,
  } satisfies typeof outflows.$inferInsert;
}
