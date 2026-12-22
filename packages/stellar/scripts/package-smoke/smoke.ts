// Type-checked (strict, nodenext) against the installed tarball's declarations by
// scripts/pack-publish.sh. It is never run: it proves the published types are complete and usable.
import {
  type ChainSource,
  type DecodeResult,
  decodeEvent,
  type EventPage,
  encodeMuxedContract,
  isDomainError,
  nativeAsset,
  type RawChainEvent,
  type Result,
  STELLAR_PASSPHRASES,
  verifySacContractId,
} from "@centrava/stellar";
import { FakeChainSource } from "@centrava/stellar/testing";

const VAULT = "CBUXN53FQBBVWURDW7A6CS5ZM4664IHN3OLXMF2VEL2TSWGFQUMFJ23S";

export const w: string = encodeMuxedContract(VAULT, 1001n);
// Routing IDs are bigint only: a JS number must not type-check.
// @ts-expect-error a number is refused
encodeMuxedContract(VAULT, 1001);

export function amountOf(event: RawChainEvent): bigint | null {
  const result: DecodeResult = decodeEvent(event);
  return result.status === "ok" ? result.event.amount : null;
}

export const check: Result<string, { reason: "contract_id_mismatch"; expectedContractId: string }> =
  verifySacContractId(
    nativeAsset(),
    "CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC",
    STELLAR_PASSPHRASES.testnet,
  );

export const source: ChainSource = new FakeChainSource();
export async function next(cursor: string): Promise<EventPage> {
  return source.fetchEvents({ filters: [], limit: 10, cursor });
}

export function describe(error: unknown): string {
  return isDomainError(error) ? `${error.code}: ${error.message}` : "unexpected";
}
