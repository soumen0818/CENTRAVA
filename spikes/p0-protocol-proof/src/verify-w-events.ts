// P0-T07: fetch the vault's events with getEvents (topic filter, NO contractIds), decode them,
// check each W transfer is attributed to the right routing ID, save raw responses as fixtures,
// and probe RPC limits (filters per request, topic arrays per filter, event ID format).
import { server, toJson, writeFixture } from "./lib/config.ts";
import { addrB64, decodeTokenEvent, fetchEvents, symB64, vaultFilters } from "./lib/events.ts";
import { readState, stateString } from "./lib/tx.ts";

interface WTransfer {
  label: string;
  id: string;
  sac: string;
  amount: string;
  hash: string;
}

const vault = stateString("vault");
const state = readState();
const expected = state.wTransfers as WTransfer[];
const startLedger = state.vaultDeployLedger as number;

// 1) Raw responses (base64 XDR, exactly what the RPC sends) → fixtures for decoder tests.
const raw = await server._getEvents({ filters: vaultFilters(vault), startLedger, limit: 100 });
writeFixture("p0-t07-getEvents-raw", {
  request: { filters: vaultFilters(vault), startLedger, limit: 100 },
  response: raw,
});

// 2) Parsed + decoded.
const { events } = await fetchEvents(vaultFilters(vault), startLedger);
const decoded = events.map(decodeTokenEvent);
writeFixture("p0-t07-decoded", decoded);

// 3) Attribution check: every expected W transfer appears once, with the right ID, token, amount.
const attribution = expected.map((x) => {
  const matches = decoded.filter((d) => d.txHash === x.hash && d.kind === "transfer" && d.to === vault);
  const d = matches[0];
  const ok =
    matches.length === 1 &&
    d !== undefined &&
    d.contractId === x.sac &&
    d.toMuxedId?.type === "u64" &&
    d.toMuxedId.value === x.id &&
    d.amount === BigInt(x.amount);
  return { label: x.label, expectedId: x.id, gotId: d?.toMuxedId ?? null, amount: d?.amount ?? null, ok };
});

// 4) Event ID format. Observed form: "<19-digit TOID>-<10-digit event index>".
const idFormat = decoded.map((d) => {
  const m = /^(\d{19})-(\d{10})$/.exec(d.id);
  if (!m) return { id: d.id, parsed: null };
  const toid = BigInt(m[1] ?? "0");
  return {
    id: d.id,
    parsed: {
      ledger: Number(toid >> 32n),
      txOrder: Number((toid >> 12n) & 0xfffffn),
      opIndex: Number(toid & 0xfffn),
      eventIndex: Number(m[2]),
    },
    ledgerMatches: Number(toid >> 32n) === d.ledger,
  };
});

// 5) Limits probes: send requests that should be at / over documented limits and record answers.
async function probe(
  label: string,
  fn: () => Promise<unknown>,
): Promise<{ label: string; ok: boolean; detail: string }> {
  try {
    await fn();
    return { label, ok: true, detail: "accepted" };
  } catch (e) {
    return { label, ok: false, detail: String((e as Error).message ?? e).slice(0, 300) };
  }
}
const topicArray = [symB64("transfer"), "*", addrB64(vault), "**"];
const probes = [
  await probe("5 filters", () =>
    server.getEvents({ filters: Array(5).fill({ topics: [topicArray] }), startLedger, limit: 1 }),
  ),
  await probe("6 filters", () =>
    server.getEvents({ filters: Array(6).fill({ topics: [topicArray] }), startLedger, limit: 1 }),
  ),
  await probe("5 topic arrays in 1 filter", () =>
    server.getEvents({ filters: [{ topics: Array(5).fill(topicArray) }], startLedger, limit: 1 }),
  ),
  await probe("6 topic arrays in 1 filter", () =>
    server.getEvents({ filters: [{ topics: Array(6).fill(topicArray) }], startLedger, limit: 1 }),
  ),
  await probe("limit 10000", () =>
    server.getEvents({ filters: [{ topics: [topicArray] }], startLedger, limit: 10_000 }),
  ),
  await probe("limit 10001", () =>
    server.getEvents({ filters: [{ topics: [topicArray] }], startLedger, limit: 10_001 }),
  ),
  await probe("5 segments + ** (too many)", () =>
    server.getEvents({
      filters: [{ topics: [[symB64("transfer"), "*", addrB64(vault), "*", "*", "**"]] }],
      startLedger,
      limit: 1,
    }),
  ),
];

const summary = {
  vault,
  eventsFound: decoded.length,
  kinds: decoded.map((d) => `${d.kind}:${d.dataShape}:topics=${d.topicCount}`),
  fourthTopicPresent: decoded
    .filter((d) => d.kind === "transfer")
    .every((d) => d.topicCount === 4 && d.sep11Asset !== null),
  sep11Values: [...new Set(decoded.map((d) => d.sep11Asset))],
  omittedContractIdsWorks: decoded.length > 0,
  attribution,
  allAttributed: attribution.every((a) => a.ok),
  idFormat,
  probes,
};
writeFixture("p0-t07-summary", summary);
console.log(toJson(summary));
if (!summary.allAttributed) process.exitCode = 1;
