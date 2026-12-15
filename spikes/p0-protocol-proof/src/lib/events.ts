// Fetch and decode CAP-67 token events that touch a vault. Spike quality, but explicit:
// amounts are bigint, routing IDs are decimal strings, unknown shapes are reported, not guessed.
import { Address, nativeToScVal, type rpc, scValToBigInt, type xdr } from "@stellar/stellar-sdk";
import { server } from "./config.ts";

export type MuxedId =
  | { type: "u64"; value: string }
  | { type: "string"; value: string }
  | { type: "bytes"; hex: string };

export interface DecodedTokenEvent {
  id: string; // RPC event ID (TOID-based)
  txHash: string;
  ledger: number;
  contractId: string; // the token contract that emitted it (SAC or not!)
  kind: "transfer" | "mint" | "burn" | "clawback" | "other";
  from: string | null;
  to: string | null; // base address (G… / C…)
  toMuxedId: MuxedId | null;
  sep11Asset: string | null; // 4th topic for SAC events, e.g. "CTEST:G…" or "native"
  amount: bigint | null;
  topicCount: number;
  dataShape: "i128" | "map" | "other";
}

export const symB64 = (s: string): string => nativeToScVal(s, { type: "symbol" }).toXdr("base64");
export const addrB64 = (a: string): string => new Address(a).toScVal().toXdr("base64");

/** Filters for everything that touches `vault`: inbound transfer, mint, and outbound transfer. */
export function vaultFilters(vault: string): rpc.Api.EventFilter[] {
  const v = addrB64(vault);
  return [
    { type: "contract", topics: [[symB64("transfer"), "*", v, "**"]] }, // inbound
    { type: "contract", topics: [[symB64("mint"), v, "**"]] }, // issuer → vault
    { type: "contract", topics: [[symB64("transfer"), v, "**"]] }, // outbound
  ];
}

export interface FetchResult {
  pages: rpc.Api.GetEventsResponse[];
  events: rpc.Api.EventResponse[];
}

/** Page through getEvents from startLedger until the RPC returns an empty page. */
export async function fetchEvents(filters: rpc.Api.EventFilter[], startLedger: number, limit = 100): Promise<FetchResult> {
  const pages: rpc.Api.GetEventsResponse[] = [];
  const events: rpc.Api.EventResponse[] = [];
  let page = await server.getEvents({ filters, startLedger, limit });
  for (;;) {
    pages.push(page);
    events.push(...page.events);
    if (page.events.length < limit) break;
    page = await server.getEvents({ filters, cursor: page.cursor, limit });
  }
  return { pages, events };
}

function addressOf(v: xdr.ScVal | undefined): string | null {
  if (!v || v.type !== "scvAddress") return null;
  return Address.fromScVal(v).toString();
}

function stringOf(v: xdr.ScVal | undefined): string | null {
  if (!v) return null;
  if (v.type === "scvString") return v.str.toString();
  if (v.type === "scvSymbol") return v.sym.toString();
  return null;
}

function muxedIdOf(v: xdr.ScVal): MuxedId | null {
  switch (v.type) {
    case "scvU64":
      return { type: "u64", value: v.u64.toString() };
    case "scvString":
      return { type: "string", value: v.str.toString() };
    case "scvBytes":
      return { type: "bytes", hex: Buffer.from(v.bytes.toXdrObject()).toString("hex") };
    case "scvVoid":
      return null;
    default:
      throw new Error(`unexpected to_muxed_id ScVal type ${v.type}`);
  }
}

export function decodeTokenEvent(e: rpc.Api.EventResponse): DecodedTokenEvent {
  const [t0, t1, t2, t3] = e.topic;
  const name = stringOf(t0);
  const kind = (["transfer", "mint", "burn", "clawback"] as const).find((k) => k === name) ?? "other";

  let from: string | null = null;
  let to: string | null = null;
  let sep11: string | null = null;
  if (kind === "transfer") {
    from = addressOf(t1);
    to = addressOf(t2);
    sep11 = stringOf(t3);
  } else if (kind === "mint") {
    to = addressOf(t1);
    sep11 = stringOf(t2);
  } else if (kind === "burn" || kind === "clawback") {
    from = addressOf(t1);
    sep11 = stringOf(t2);
  }

  let amount: bigint | null = null;
  let toMuxedId: MuxedId | null = null;
  let dataShape: DecodedTokenEvent["dataShape"] = "other";
  const v = e.value;
  if (v.type === "scvI128") {
    dataShape = "i128";
    amount = scValToBigInt(v);
  } else if (v.type === "scvMap") {
    dataShape = "map";
    for (const entry of v.map ?? []) {
      const key = stringOf(entry.key);
      if (key === "amount") amount = scValToBigInt(entry.val);
      else if (key === "to_muxed_id") toMuxedId = muxedIdOf(entry.val);
    }
  }

  return {
    id: e.id,
    txHash: e.txHash,
    ledger: e.ledger,
    contractId: e.contractId?.contractId() ?? "",
    kind,
    from,
    to,
    toMuxedId,
    sep11Asset: sep11,
    amount,
    topicCount: e.topic.length,
    dataShape,
  };
}
