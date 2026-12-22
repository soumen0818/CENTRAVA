import { readFileSync } from "node:fs";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  addr,
  bool,
  bytes,
  CTEST_SEP11,
  dataMap,
  i128,
  rawStr,
  SENDER,
  str,
  sym,
  tokenEvent,
  u64,
  VAULT,
} from "../../test/fixtures/synthetic-events.js";
import {
  CURRENT_DECODER_VERSION,
  DECODER_VERSIONS,
  decodeEvent,
  type RpcRawEvent,
  rawChainEventFromRpc,
} from "./decode-event.js";
import type { DecodedTokenEvent, DecodeResult, RawChainEvent, Routing } from "./decoded-event.js";

interface SpikeDecoded {
  kind: string;
  contractId: string;
  from: string | null;
  to: string | null;
  toMuxedId: { type: "u64" | "string"; value: string } | { type: "bytes"; hex: string } | null;
  sep11Asset: string | null;
  amount: string;
}
interface P0Fixture {
  source: string;
  raw: RpcRawEvent;
  spike: SpikeDecoded;
}

const P0: readonly P0Fixture[] = (
  JSON.parse(readFileSync(new URL("../../test/fixtures/p0-events.json", import.meta.url), "utf8")) as {
    events: P0Fixture[];
  }
).events;

const I128_MAX = 2n ** 127n - 1n;

function decodedOk(raw: RawChainEvent): DecodedTokenEvent {
  const result = decodeEvent(raw);
  if (result.status !== "ok") throw new Error(`expected ok, got ${JSON.stringify(result)}`);
  return result.event;
}

function expectSkip(raw: RawChainEvent, reason: string): void {
  expect(decodeEvent(raw)).toMatchObject({ status: "skip", reason });
}

function expectError(raw: RawChainEvent, reason: string): void {
  const result = decodeEvent(raw);
  expect(result).toMatchObject({ status: "error", reason });
  if (result.status === "error") expect(result.detail.length).toBeGreaterThan(0);
}

function spikeRouting(spike: SpikeDecoded): Routing {
  const id = spike.toMuxedId;
  if (id === null) return { kind: "none" };
  if (id.type === "bytes") return { kind: "bytes", hex: id.hex };
  return id.type === "u64" ? { kind: "u64", value: BigInt(id.value) } : { kind: "text", value: id.value };
}

describe("P0 testnet fixtures", () => {
  it("cover every case recorded in P0 (16 distinct events)", () => {
    expect(P0).toHaveLength(16);
    expect(new Set(P0.map((f) => f.raw.id)).size).toBe(16);
  });

  it.each(P0.map((f) => [f.raw.id, f] as const))("%s decodes to what the P0 spike recorded", (_id, fixture) => {
    const event = decodedOk(rawChainEventFromRpc(fixture.raw));
    expect(event.kind).toBe(fixture.spike.kind);
    expect(event.contractId).toBe(fixture.spike.contractId);
    expect(event.from).toBe(fixture.spike.from);
    expect(event.to).toBe(fixture.spike.to);
    expect(event.amount).toBe(BigInt(fixture.spike.amount));
    expect(event.routing).toEqual(spikeRouting(fixture.spike));
    expect(event.sep11Asset).toBe(fixture.spike.sep11Asset);
    expect(event).toMatchObject({
      decoderVersion: 1,
      eventId: fixture.raw.id,
      ledger: fixture.raw.ledger,
      txHash: fixture.raw.txHash,
      operationIndex: fixture.raw.operationIndex,
      eventIndex: 0,
      ledgerClosedAt: new Date(fixture.raw.ledgerClosedAt).toISOString(),
    });
  });

  it("match the recorded snapshot exactly (any change in output is visible in review)", () => {
    const results = P0.map((f) => decodeEvent(rawChainEventFromRpc(f.raw)));
    expect(results).toMatchSnapshot();
  });

  it("decode the key P0 cases as expected", () => {
    const byId = (id: string) => {
      const fixture = P0.find((f) => f.raw.id.startsWith(id));
      if (fixture === undefined) throw new Error(`no fixture ${id}`);
      return decodedOk(rawChainEventFromRpc(fixture.raw));
    };
    // W transfer to the vault, routing ID 2^63-1 kept exact.
    expect(byId("0026918415469940736")).toMatchObject({
      kind: "transfer",
      to: VAULT,
      routing: { kind: "u64", value: 9223372036854775807n },
    });
    // Issuer minted straight to a W address: 3 topics, no sender.
    expect(byId("0026918565793812480")).toMatchObject({ kind: "mint", from: null, to: VAULT });
    // Withdrawal from the vault: an outbound transfer.
    expect(byId("0026918570088767488")).toMatchObject({ kind: "transfer", from: VAULT });
    // Classic payment with MEMO_TEXT, and one without any routing.
    expect(byId("0026918492779319296").routing).toEqual({ kind: "text", value: "cust-1002" });
    expect(byId("0026918514254172160").routing).toEqual({ kind: "none" });
    // The forged event from a fake token decodes fine: the decoder reports, the allow-list decides.
    expect(byId("0026918724707614720")).toMatchObject({
      contractId: "CDE3MVSNSRQ42J2MKPVKDK7U2N7BNLDGUB5CKHVPQNGDZDGLRW72QFLE",
      sep11Asset: CTEST_SEP11,
      amount: 10000000000000000n,
    });
  });
});

describe("synthetic token events (CAP-67 shapes not seen in P0)", () => {
  it("burn: sent to the issuer; no receiver, no routing", () => {
    expect(decodedOk(tokenEvent([sym("burn"), addr(VAULT), str(CTEST_SEP11)], i128(500n)))).toMatchObject({
      kind: "burn",
      from: VAULT,
      to: null,
      amount: 500n,
      routing: { kind: "none" },
      sep11Asset: CTEST_SEP11,
    });
  });

  it("clawback: taken back by the issuer", () => {
    expect(decodedOk(tokenEvent([sym("clawback"), addr(VAULT), str(CTEST_SEP11)], i128(42n)))).toMatchObject({
      kind: "clawback",
      from: VAULT,
      to: null,
      amount: 42n,
    });
  });

  it("SEP-41 tokens without the asset topic: transfer with 3 topics, mint with 2", () => {
    expect(decodedOk(tokenEvent([sym("transfer"), addr(SENDER), addr(VAULT)], i128(1n)))).toMatchObject({
      kind: "transfer",
      sep11Asset: null,
    });
    expect(decodedOk(tokenEvent([sym("mint"), addr(VAULT)], i128(1n)))).toMatchObject({
      kind: "mint",
      sep11Asset: null,
    });
    expect(decodedOk(tokenEvent([sym("burn"), addr(VAULT)], i128(1n)))).toMatchObject({
      kind: "burn",
      sep11Asset: null,
    });
  });

  it("keeps the full u64 range of to_muxed_id, beyond what Centrava allocates", () => {
    const value = dataMap([
      ["amount", i128(1n)],
      ["to_muxed_id", u64(2n ** 64n - 1n)],
    ]);
    expect(
      decodedOk(tokenEvent([sym("transfer"), addr(SENDER), addr(VAULT), str(CTEST_SEP11)], value)).routing,
    ).toEqual({
      kind: "u64",
      value: 18446744073709551615n,
    });
  });

  it("accepts map keys in either order, and a map with only an amount", () => {
    const reversed = dataMap([
      ["to_muxed_id", u64(7n)],
      ["amount", i128(9n)],
    ]);
    const topics = [sym("transfer"), addr(SENDER), addr(VAULT), str(CTEST_SEP11)];
    expect(decodedOk(tokenEvent(topics, reversed))).toMatchObject({ amount: 9n, routing: { kind: "u64", value: 7n } });
    expect(decodedOk(tokenEvent(topics, dataMap([["amount", i128(9n)]]))).routing).toEqual({ kind: "none" });
  });

  it("keeps a memo that is not clean UTF-8 (or has a zero byte) as bytes, so it can still be stored", () => {
    const topics = [sym("transfer"), addr(SENDER), addr(VAULT), str("native")];
    const memo = (value: Uint8Array) =>
      decodedOk(
        tokenEvent(
          topics,
          dataMap([
            ["amount", i128(1n)],
            ["to_muxed_id", rawStr(value)],
          ]),
        ),
      ).routing;
    expect(memo(new Uint8Array([0xff, 0xfe, 0x41]))).toEqual({ kind: "bytes", hex: "fffe41" });
    expect(memo(new Uint8Array([0x61, 0x00, 0x62]))).toEqual({ kind: "bytes", hex: "610062" });
    expect(memo(new TextEncoder().encode("Zahlung für Bob ✓"))).toEqual({ kind: "text", value: "Zahlung für Bob ✓" });
    expect(memo(new Uint8Array([]))).toEqual({ kind: "text", value: "" });
  });

  it("reports bytes memos as lowercase hex", () => {
    const value = dataMap([
      ["amount", i128(1n)],
      ["to_muxed_id", bytes(new Uint8Array([0xab, 0x01]))],
    ]);
    expect(decodedOk(tokenEvent([sym("transfer"), addr(SENDER), addr(VAULT)], value)).routing).toEqual({
      kind: "bytes",
      hex: "ab01",
    });
  });

  it("accepts the largest i128 amount", () => {
    expect(decodedOk(tokenEvent([sym("transfer"), addr(SENDER), addr(VAULT)], i128(I128_MAX))).amount).toBe(I128_MAX);
  });

  it("accepts claimable balance and liquidity pool addresses (classic operations, CAP-67)", () => {
    const pool = "LA7QYNF7SOWQ3GLR2BGMZEHXAVIRZA4KVWLTJJFC7MGXUA74P7UJUPJN";
    const balance = "BAAD6DBUX6J22DMZOHIEZTEQ64CVCHEDRKWZONFEUL5Q26QD7R76RGR4TU";
    expect(decodedOk(tokenEvent([sym("transfer"), addr(pool), addr(VAULT)], i128(1n))).from).toBe(pool);
    expect(decodedOk(tokenEvent([sym("transfer"), addr(balance), addr(VAULT)], i128(1n))).from).toBe(balance);
  });

  it("parses the event index from the event ID and normalises the close time", () => {
    const event = decodedOk(
      tokenEvent([sym("transfer"), addr(SENDER), addr(VAULT)], i128(1n), { ledgerClosedAt: "2026-12-15T18:49:38.5Z" }),
    );
    expect(event.eventIndex).toBe(1);
    expect(event.ledgerClosedAt).toBe("2026-12-15T18:49:38.500Z");
  });
});

describe("skips (valid, but nothing to record)", () => {
  const transfer = [sym("transfer"), addr(SENDER), addr(VAULT)];

  it("system events", () => {
    expectSkip(tokenEvent(transfer, i128(1n), { type: "system" }), "not_contract_event");
  });

  it("other SAC and contract events: fee, approve, set_authorized, set_admin", () => {
    expectSkip(tokenEvent([sym("fee"), addr(SENDER)], i128(-100n)), "other_event");
    expectSkip(tokenEvent([sym("approve"), addr(SENDER), addr(VAULT), str(CTEST_SEP11)], i128(5n)), "other_event");
    expectSkip(tokenEvent([sym("set_authorized"), addr(SENDER), str(CTEST_SEP11)], bool(true)), "other_event");
    expect(decodeEvent(tokenEvent([sym("set_admin"), addr(SENDER)], addr(VAULT)))).toEqual({
      status: "skip",
      reason: "other_event",
      detail: "set_admin",
    });
  });

  it("events whose first topic is not a symbol, or that have no topics", () => {
    expectSkip(tokenEvent([str("transfer"), addr(SENDER), addr(VAULT)], i128(1n)), "not_token_event");
    expectSkip(tokenEvent([], i128(1n)), "not_token_event");
  });

  it("a movement of zero units", () => {
    expectSkip(tokenEvent(transfer, i128(0n)), "zero_amount");
  });
});

describe("errors (unknown shapes are reported, never guessed)", () => {
  const FROM = addr(SENDER);
  const TO = addr(VAULT);
  const ASSET = str(CTEST_SEP11);

  it("wrong number of topics for the event name", () => {
    expectError(tokenEvent([sym("transfer"), FROM], i128(1n)), "unexpected_topics");
    expectError(tokenEvent([sym("transfer"), FROM, TO, ASSET, ASSET], i128(1n)), "unexpected_topics");
    expectError(tokenEvent([sym("mint"), FROM, TO, ASSET], i128(1n)), "unexpected_topics"); // pre-CAP-67 mint
    // A valid mint plus one extra topic must not be accepted with the extra silently ignored.
    expectError(tokenEvent([sym("mint"), TO, ASSET, ASSET], i128(1n)), "unexpected_topics");
    expectError(tokenEvent([sym("burn"), FROM, ASSET, ASSET], i128(1n)), "unexpected_topics");
    expectError(tokenEvent([sym("burn")], i128(1n)), "unexpected_topics");
  });

  it("topics of the wrong type", () => {
    expectError(tokenEvent([sym("transfer"), str(SENDER), TO], i128(1n)), "unexpected_topics");
    expectError(tokenEvent([sym("transfer"), FROM, TO, sym("native")], i128(1n)), "unexpected_topics");
    expectError(tokenEvent([sym("transfer"), FROM, TO, rawStr(new Uint8Array([0xff]))], i128(1n)), "unexpected_topics");
  });

  it("muxed addresses in topics (CAP-67 puts muxed information only in to_muxed_id)", () => {
    const m = "MA7QYNF7SOWQ3GLR2BGMZEHXAVIRZA4KVWLTJJFC7MGXUA74P7UJUAAAAAAAAAAAACJUQ";
    const w = "WBUXN53FQBBVWURDW7A6CS5ZM4664IHN3OLXMF2VEL2TSWGFQUMFIAAAAAAAAAAD5GO4A";
    expectError(tokenEvent([sym("transfer"), addr(m), TO], i128(1n)), "unexpected_topics");
    expectError(tokenEvent([sym("transfer"), FROM, addr(w)], i128(1n)), "unexpected_topics");
    expectError(tokenEvent([sym("mint"), addr(w)], i128(1n)), "unexpected_topics");
  });

  it("data that is not i128 or the CAP-67 map", () => {
    const transfer = [sym("transfer"), FROM, TO, ASSET];
    expectError(tokenEvent(transfer, u64(1n)), "unexpected_data");
    expectError(tokenEvent(transfer, str("100")), "unexpected_data");
    expectError(tokenEvent(transfer, dataMap([["to_muxed_id", u64(1n)]])), "unexpected_data");
    expectError(tokenEvent(transfer, dataMap([["amount", u64(1n)]])), "unexpected_data");
    expectError(
      tokenEvent(
        transfer,
        dataMap([
          ["amount", i128(1n)],
          ["memo", u64(1n)],
        ]),
      ),
      "unexpected_data",
    );
    expectError(
      tokenEvent(
        transfer,
        dataMap([
          ["amount", i128(1n)],
          ["amount", i128(2n)],
        ]),
      ),
      "unexpected_data",
    );
    expectError(
      tokenEvent(
        transfer,
        dataMap([
          ["amount", i128(1n)],
          ["to_muxed_id", u64(1n)],
          ["to_muxed_id", u64(2n)],
        ]),
      ),
      "unexpected_data",
    );
  });

  it("burn and clawback never carry a data map", () => {
    const map = dataMap([
      ["amount", i128(1n)],
      ["to_muxed_id", u64(1n)],
    ]);
    expectError(tokenEvent([sym("burn"), FROM, ASSET], map), "unexpected_data");
    expectError(tokenEvent([sym("clawback"), FROM, ASSET], map), "unexpected_data");
  });

  it("to_muxed_id of a type CAP-67 does not define", () => {
    for (const routing of [i128(1n), sym("abc"), addr(SENDER), bool(true)]) {
      expectError(
        tokenEvent(
          [sym("transfer"), FROM, TO],
          dataMap([
            ["amount", i128(1n)],
            ["to_muxed_id", routing],
          ]),
        ),
        "unexpected_routing",
      );
    }
  });

  it("negative amounts", () => {
    expectError(tokenEvent([sym("transfer"), FROM, TO], i128(-1n)), "negative_amount");
    expectError(tokenEvent([sym("burn"), FROM], i128(-(2n ** 127n))), "negative_amount");
  });

  it("XDR that does not parse", () => {
    const good = tokenEvent([sym("transfer"), FROM, TO], i128(1n));
    expectError({ ...good, valueXdr: "!!!" }, "invalid_xdr");
    expectError({ ...good, valueXdr: "" }, "invalid_xdr");
    expectError({ ...good, valueXdr: "AAAA" }, "invalid_xdr");
    expectError({ ...good, valueXdr: `${good.valueXdr.slice(0, -4)}AAAAAAAA` }, "invalid_xdr");
    expectError({ ...good, valueXdr: "A".repeat(20_000) }, "invalid_xdr");
    expectError({ ...good, topicsXdr: [good.topicsXdr[0] ?? "", "AAAA", good.topicsXdr[2] ?? ""] }, "invalid_xdr");
    expectError({ ...good, topicsXdr: ["not base64!"] }, "invalid_xdr");
  });

  it("a malformed envelope", () => {
    const topics = [sym("transfer"), FROM, TO];
    const bad: Partial<Record<keyof RawChainEvent, unknown>>[] = [
      { eventId: "26918213606494208-0" },
      { eventId: "0026918213606494208-0000000000 " },
      { ledger: 6267386 }, // does not match the TOID in the event ID
      { ledger: 0 },
      { ledger: 6267385.5 },
      { ledger: "6267385" },
      { txHash: "D7352582E5510ED5D121D5523090409EDE21B84912B8FF9D54B1CF836CD68BDE" },
      { txHash: "abc" },
      { operationIndex: -1 },
      { operationIndex: 1.5 },
      { contractId: SENDER },
      { contractId: "" },
      { ledgerClosedAt: "2026-02-30T00:00:00Z" },
      { ledgerClosedAt: "2026-12-15 18:49:38" },
      { ledgerClosedAt: "2026-12-15T18:49:38+01:00" },
      { ledgerClosedAt: 1797948468 },
    ];
    for (const override of bad) expectError(tokenEvent(topics, i128(1n), override), "invalid_envelope");
  });
});

describe("robustness", () => {
  it("never throws, whatever it is given", () => {
    const anything = fc.oneof(
      fc.string(),
      fc.integer(),
      fc.constant(null),
      fc.constant(undefined),
      fc.array(fc.string()),
    );
    fc.assert(
      fc.property(
        fc.record({
          eventId: anything,
          type: fc.oneof(fc.constant("contract"), anything),
          ledger: anything,
          ledgerClosedAt: anything,
          txHash: anything,
          operationIndex: anything,
          contractId: anything,
          topicsXdr: fc.oneof(fc.array(fc.base64String()), anything),
          valueXdr: fc.oneof(fc.base64String(), anything),
        }),
        (raw) => {
          const result = decodeEvent(raw as unknown as RawChainEvent);
          expect(["ok", "skip", "error"]).toContain(result.status);
        },
      ),
      { numRuns: 500 },
    );
  });

  it("turns an unexpected failure inside the decoder into decoder_failure instead of throwing", () => {
    const raw = tokenEvent([sym("transfer"), addr(SENDER), addr(VAULT)], i128(1n));
    const exploding = Object.defineProperty({ ...raw }, "valueXdr", {
      get() {
        throw new RangeError("boom");
      },
    });
    expect(decodeEvent(exploding)).toEqual({
      status: "error",
      reason: "decoder_failure",
      detail: "unexpected RangeError while decoding",
    });
  });

  it("never throws on corrupted real events, and never reports a corrupted amount as ok silently", () => {
    const fixtures = P0.map((f) => rawChainEventFromRpc(f.raw));
    fc.assert(
      fc.property(fc.constantFrom(...fixtures), fc.nat(), fc.integer({ min: 1, max: 255 }), (raw, at, flip) => {
        const bytesOf = Buffer.from(raw.valueXdr, "base64");
        const position = at % bytesOf.length;
        bytesOf[position] = (bytesOf[position] ?? 0) ^ flip;
        const result: DecodeResult = decodeEvent({ ...raw, valueXdr: bytesOf.toString("base64") });
        expect(["ok", "skip", "error"]).toContain(result.status);
        if (result.status === "ok") expect(result.event.amount).toBeGreaterThan(0n);
      }),
      { numRuns: 1000 },
    );
  });

  it("gives every ok result fields that fit the deposits and outflows tables", () => {
    for (const fixture of P0) {
      const event = decodedOk(rawChainEventFromRpc(fixture.raw));
      expect(event.amount >= 1n && event.amount <= I128_MAX).toBe(true);
      expect(event.ledger).toBeGreaterThanOrEqual(1);
      expect(event.operationIndex).toBeGreaterThanOrEqual(0);
      expect(event.eventIndex).toBeGreaterThanOrEqual(0);
      expect(event.decoderVersion).toBeGreaterThanOrEqual(1);
      expect(event.txHash).toMatch(/^[0-9a-f]{64}$/);
    }
  });
});

describe("versions", () => {
  it("decodes with the current version by default, and identically when asked for version 1", () => {
    const raw = rawChainEventFromRpc(P0[0]?.raw as RpcRawEvent);
    expect(CURRENT_DECODER_VERSION).toBe(1);
    expect(DECODER_VERSIONS).toEqual([1]);
    expect(decodeEvent(raw, 1)).toEqual(decodeEvent(raw));
  });

  it("is deterministic: the same bytes always give the same result", () => {
    for (const fixture of P0) {
      const raw = rawChainEventFromRpc(fixture.raw);
      expect(decodeEvent(raw)).toEqual(decodeEvent(raw));
    }
  });

  it("refuses a decoder version that does not exist (a caller bug, so it throws)", () => {
    const raw = rawChainEventFromRpc(P0[0]?.raw as RpcRawEvent);
    for (const version of [0, 2, -1, Number.NaN]) {
      expect(() => decodeEvent(raw, version)).toThrow(/no event decoder/);
    }
  });
});
