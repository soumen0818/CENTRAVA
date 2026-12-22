// Builders for synthetic token events, for shapes that did not occur in the P0 testnet runs (burn,
// clawback, fee, SEP-41 tokens without the asset topic) and for malformed input. Shapes follow
// CAP-67 ("Unified Asset Events", Final, Protocol 23).
import { Address, nativeToScVal, xdr } from "@stellar/stellar-sdk";
import type { RawChainEvent } from "../../src/events/decoded-event.js";

export const VAULT = "CBUXN53FQBBVWURDW7A6CS5ZM4664IHN3OLXMF2VEL2TSWGFQUMFJ23S";
export const SENDER = "GB57QKWQUO753NJM5C2LBCAHOKMGFEYM2PRG6OILGNG6G63SQKS4OU6Y";
export const CTEST_SAC = "CCWBO6JZ77QHNHYNHMP7QP5XYH6MGYXXMSEYAIR4LMGF32PVFVUDB3P2";
export const CTEST_SEP11 = "CTEST:GBNCHI5I3KPO2KRTO4LSN4DSZK2DZHA6L5ZCCSHOT4CBEBOWIAUZFVVF";

export const sym = (name: string): xdr.ScVal => nativeToScVal(name, { type: "symbol" });
export const str = (text: string): xdr.ScVal => nativeToScVal(text, { type: "string" });
export const addr = (address: string): xdr.ScVal => new Address(address).toScVal();
export const i128 = (value: bigint): xdr.ScVal => nativeToScVal(value, { type: "i128" });
export const u64 = (value: bigint): xdr.ScVal => nativeToScVal(value, { type: "u64" });
export const bytes = (value: Uint8Array): xdr.ScVal => nativeToScVal(value, { type: "bytes" });
export const bool = (value: boolean): xdr.ScVal => xdr.ScVal.scvBool(value);
/** An scvString holding arbitrary bytes (a sender-controlled memo can be any bytes). */
export const rawStr = (value: Uint8Array): xdr.ScVal => xdr.ScVal.scvString(value);

/** A CAP-67 data map: entries in the given order, keys as symbols. */
export function dataMap(entries: readonly (readonly [string, xdr.ScVal])[]): xdr.ScVal {
  return xdr.ScVal.scvMap(entries.map(([key, val]) => new xdr.ScMapEntry({ key: sym(key), val })));
}

const LEDGER = 6267385;
// TOID for (ledger, tx 13, op 0) as in the first P0 fixture.
const EVENT_ID = `${((BigInt(LEDGER) << 32n) | (13n << 12n)).toString().padStart(19, "0")}-0000000001`;

/** A valid stored event around the given topics and value; fields can be overridden. */
export function tokenEvent(
  topics: readonly xdr.ScVal[],
  value: xdr.ScVal,
  overrides: Partial<Record<keyof RawChainEvent, unknown>> = {},
): RawChainEvent {
  return {
    eventId: EVENT_ID,
    type: "contract",
    ledger: LEDGER,
    ledgerClosedAt: "2026-12-15T18:49:38Z",
    txHash: "d7352582e5510ed5d121d5523090409ede21b84912b8ff9d54b1cf836cd68bde",
    operationIndex: 0,
    contractId: CTEST_SAC,
    topicsXdr: topics.map((t) => t.toXdr("base64")),
    valueXdr: value.toXdr("base64"),
    ...overrides,
  } as RawChainEvent;
}
