// Versioned event decoding (stellar-integration.md §4.1). Every stored deposit and outflow records
// the decoder version that produced it; a replay can decode with the same version (identical
// result) or with the current one (to detect divergence, plan P4-T07). Old versions stay here.
import { DomainError } from "@centrava/core";
import type { DecodeResult, RawChainEvent } from "./decoded-event.js";
import { DECODER_V1, decodeEventV1 } from "./decoder-v1.js";

/** The version new events are decoded with. */
export const CURRENT_DECODER_VERSION = DECODER_V1;

const DECODERS: ReadonlyMap<number, (raw: RawChainEvent) => DecodeResult> = new Map([[DECODER_V1, decodeEventV1]]);

/** Every decoder version that can still decode stored events. */
export const DECODER_VERSIONS: readonly number[] = [...DECODERS.keys()];

/**
 * Decodes one stored event. Never throws for any event content: unknown shapes come back as
 * `{ status: "error" }`. Throws only when asked for a decoder version that does not exist, which is
 * a bug in the caller.
 */
export function decodeEvent(raw: RawChainEvent, version: number = CURRENT_DECODER_VERSION): DecodeResult {
  const decoder = DECODERS.get(version);
  if (decoder === undefined) {
    throw new DomainError("invariant_violation", `no event decoder with version ${String(version)}`);
  }
  return decoder(raw);
}

/** Field names of the raw RPC event (`getEvents` without parsing) mapped to the stored form. */
export interface RpcRawEvent {
  readonly id: string;
  readonly type: string;
  readonly ledger: number;
  readonly ledgerClosedAt: string;
  readonly txHash: string;
  readonly operationIndex: number;
  readonly contractId: string;
  readonly topic?: readonly string[];
  readonly value: string;
}

/** Converts an event from the RPC's raw `getEvents` response into the stored form. */
export function rawChainEventFromRpc(event: RpcRawEvent): RawChainEvent {
  return {
    eventId: event.id,
    type: event.type,
    ledger: event.ledger,
    ledgerClosedAt: event.ledgerClosedAt,
    txHash: event.txHash,
    operationIndex: event.operationIndex,
    contractId: event.contractId,
    topicsXdr: event.topic ?? [],
    valueXdr: event.value,
  };
}
