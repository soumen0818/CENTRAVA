import { DomainError } from "@centrava/core";
import { Keypair, StrKey } from "@stellar/stellar-sdk";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  MUXED_ACCOUNT_FIXTURES,
  MUXED_CONTRACT_FIXTURES,
  SEP23_ACCOUNT,
  SEP23_CONTRACT,
  SEP23_INVALID,
  TESTNET_ACCOUNT,
  TESTNET_VAULT,
} from "../../test/fixtures/muxed-addresses.js";
import {
  type AddressErrorReason,
  addressKind,
  assertU64,
  baseAddress,
  decodeMuxedAccount,
  decodeMuxedContract,
  encodeMuxedAccount,
  encodeMuxedContract,
  parseAddress,
  parseU64,
  U64_MAX,
} from "./muxed-address.js";

const BASE32 = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";

/** Runs `fn`, expects a validation DomainError with `reason`, and returns it. */
function refusal(fn: () => unknown, reason: AddressErrorReason): DomainError {
  try {
    fn();
  } catch (error) {
    expect(error).toBeInstanceOf(DomainError);
    const domain = error as DomainError;
    expect(domain.code).toBe("validation_failed");
    expect(domain.details["reason"]).toBe(reason);
    return domain;
  }
  throw new Error("expected a refusal, but the call succeeded");
}

const W_1001 = MUXED_CONTRACT_FIXTURES.find((f) => f.id === 1001n)?.address ?? "";
const M_1001 = MUXED_ACCOUNT_FIXTURES.find((f) => f.id === 1001n)?.address ?? "";

describe("golden fixtures", () => {
  it("cover every ID the plan requires, for both W and M", () => {
    const required = [0n, 1n, 1001n, 2n ** 53n + 1n, 2n ** 63n - 1n, 2n ** 64n - 1n];
    for (const fixtures of [MUXED_CONTRACT_FIXTURES, MUXED_ACCOUNT_FIXTURES]) {
      expect(fixtures.map((f) => f.id)).toEqual(expect.arrayContaining(required));
    }
  });

  it.each(MUXED_CONTRACT_FIXTURES)("W $label ($source) encodes and decodes exactly", (f) => {
    expect(encodeMuxedContract(f.base, f.id)).toBe(f.address);
    expect(decodeMuxedContract(f.address)).toEqual({ contractId: f.base, id: f.id });
    expect(parseAddress(f.address)).toEqual({ kind: "muxed_contract", base: f.base, id: f.id });
    expect(baseAddress(f.address)).toBe(f.base);
  });

  it.each(MUXED_ACCOUNT_FIXTURES)("M $label ($source) encodes and decodes exactly", (f) => {
    expect(encodeMuxedAccount(f.base, f.id)).toBe(f.address);
    expect(decodeMuxedAccount(f.address)).toEqual({ accountId: f.base, id: f.id });
    expect(parseAddress(f.address)).toEqual({ kind: "muxed_account", base: f.base, id: f.id });
    expect(baseAddress(f.address)).toBe(f.base);
  });

  it("keeps IDs above 2^53 exact (they would be corrupted as a JS number)", () => {
    const id = 2n ** 53n + 1n;
    expect(Number(id).toString()).not.toBe(id.toString()); // why number is banned
    expect(decodeMuxedContract(encodeMuxedContract(TESTNET_VAULT, id)).id).toBe(id);
  });
});

describe("addressKind and parseAddress", () => {
  it("recognises the four kinds", () => {
    expect(addressKind(TESTNET_ACCOUNT)).toBe("account");
    expect(addressKind(TESTNET_VAULT)).toBe("contract");
    expect(addressKind(M_1001)).toBe("muxed_account");
    expect(addressKind(W_1001)).toBe("muxed_contract");
  });

  it("returns base addresses unchanged", () => {
    expect(parseAddress(SEP23_ACCOUNT)).toEqual({ kind: "account", base: SEP23_ACCOUNT, id: null });
    expect(parseAddress(SEP23_CONTRACT)).toEqual({ kind: "contract", base: SEP23_CONTRACT, id: null });
    expect(baseAddress(SEP23_ACCOUNT)).toBe(SEP23_ACCOUNT);
    expect(baseAddress(SEP23_CONTRACT)).toBe(SEP23_CONTRACT);
  });

  it("returns null for other valid strkey types (seed, pool, balance, signed payload)", () => {
    const others = [
      Keypair.random().secret(),
      StrKey.encodePreAuthTx(new Uint8Array(32)),
      StrKey.encodeSha256Hash(new Uint8Array(32)),
      "LA7QYNF7SOWQ3GLR2BGMZEHXAVIRZA4KVWLTJJFC7MGXUA74P7UJUPJN",
      "BAAD6DBUX6J22DMZOHIEZTEQ64CVCHEDRKWZONFEUL5Q26QD7R76RGR4TU",
      "PA7QYNF7SOWQ3GLR2BGMZEHXAVIRZA4KVWLTJJFC7MGXUA74P7UJUAAAAAQACAQDAQCQMBYIBEFAWDANBYHRAEISCMKBKFQXDAMRUGY4DUPB6IBZGM",
    ];
    for (const other of others) expect(addressKind(other)).toBeNull();
  });

  it.each(SEP23_INVALID)("rejects SEP-23 invalid case: $why", ({ address }) => {
    expect(addressKind(address)).toBeNull();
    refusal(() => parseAddress(address), "malformed");
  });

  it("is strict: no case folding, no trimming, nothing empty or oversized", () => {
    for (const bad of [
      W_1001.toLowerCase(),
      ` ${W_1001}`,
      `${W_1001}\n`,
      "",
      "W",
      W_1001.repeat(4),
      "W".repeat(10_000),
    ]) {
      expect(addressKind(bad)).toBeNull();
    }
  });

  it("rejects non-string input without throwing", () => {
    for (const bad of [undefined, null, 42, 1001n, {}]) {
      expect(addressKind(bad as unknown as string)).toBeNull();
    }
  });
});

describe("refusals", () => {
  it("requires the exact kind for each argument", () => {
    refusal(() => encodeMuxedContract(TESTNET_ACCOUNT, 1n), "wrong_kind");
    refusal(() => encodeMuxedContract(W_1001, 1n), "wrong_kind");
    refusal(() => encodeMuxedAccount(TESTNET_VAULT, 1n), "wrong_kind");
    refusal(() => encodeMuxedAccount(M_1001, 1n), "wrong_kind");
    refusal(() => decodeMuxedContract(M_1001), "wrong_kind");
    refusal(() => decodeMuxedContract(TESTNET_VAULT), "wrong_kind");
    refusal(() => decodeMuxedAccount(W_1001), "wrong_kind");
    refusal(() => decodeMuxedAccount(TESTNET_ACCOUNT), "wrong_kind");
  });

  it("names the expected kind in the details", () => {
    const error = refusal(() => decodeMuxedContract(M_1001), "wrong_kind");
    expect(error.details).toMatchObject({ field: "address", expected: "a muxed contract address (W…)" });
  });

  it("refuses IDs that are not bigint, even if a caller casts around the types", () => {
    for (const id of [1001, 0, Number.MAX_SAFE_INTEGER, "1001"]) {
      refusal(() => encodeMuxedContract(TESTNET_VAULT, id as unknown as bigint), "id_not_bigint");
      refusal(() => encodeMuxedAccount(TESTNET_ACCOUNT, id as unknown as bigint), "id_not_bigint");
    }
  });

  it("refuses IDs outside [0, 2^64-1]", () => {
    for (const id of [-1n, U64_MAX + 1n, 2n ** 128n]) {
      refusal(() => encodeMuxedContract(TESTNET_VAULT, id), "id_out_of_range");
      refusal(() => encodeMuxedAccount(TESTNET_ACCOUNT, id), "id_out_of_range");
      refusal(() => assertU64(id), "id_out_of_range");
    }
  });

  it("never repeats the input, so a pasted secret seed cannot leak into logs", () => {
    const seed = Keypair.random().secret();
    for (const call of [
      () => parseAddress(seed),
      () => decodeMuxedContract(seed),
      () => encodeMuxedContract(seed, 1n),
      () => encodeMuxedAccount(seed, 1n),
    ]) {
      const error = refusal(call, "malformed");
      const visible = `${error.message} ${JSON.stringify(error.details)} ${String(error.stack)}`;
      expect(visible).not.toContain(seed);
      expect(visible).not.toContain(seed.slice(1, 20));
      expect(error.cause).toBeUndefined();
    }
  });
});

describe("parseU64", () => {
  it("parses canonical decimal strings across the whole range", () => {
    expect(parseU64("0")).toBe(0n);
    expect(parseU64("1001")).toBe(1001n);
    expect(parseU64("9007199254740993")).toBe(2n ** 53n + 1n);
    expect(parseU64("18446744073709551615")).toBe(U64_MAX);
  });

  it("refuses anything else", () => {
    for (const bad of ["", "01", "-1", "+1", "1.0", "1e3", " 1", "1 ", "0x10", "١٢", "abc"]) {
      refusal(() => parseU64(bad), "malformed");
    }
    refusal(() => parseU64("18446744073709551616"), "id_out_of_range");
    refusal(() => parseU64("9".repeat(10_000)), "malformed");
    refusal(() => parseU64(1001 as unknown as string), "malformed");
  });

  it("names the field it was given", () => {
    expect(refusal(() => parseU64("x", "routing_id"), "malformed").details["field"]).toBe("routing_id");
  });
});

describe("properties", () => {
  const key32 = fc.uint8Array({ minLength: 32, maxLength: 32 });
  const u64 = fc.bigInt({ min: 0n, max: U64_MAX });

  it("W: decode(encode(contract, id)) gives back the same contract and id", () => {
    fc.assert(
      fc.property(key32, u64, (key, id) => {
        const contractId = StrKey.encodeContract(key);
        const address = encodeMuxedContract(contractId, id);
        expect(address).toMatch(/^W[A-Z2-7]{68}$/);
        expect(decodeMuxedContract(address)).toEqual({ contractId, id });
        expect(parseU64(id.toString())).toBe(id);
      }),
    );
  });

  it("M: decode(encode(account, id)) gives back the same account and id", () => {
    fc.assert(
      fc.property(key32, u64, (key, id) => {
        const accountId = StrKey.encodeEd25519PublicKey(key);
        const address = encodeMuxedAccount(accountId, id);
        expect(address).toMatch(/^M[A-Z2-7]{68}$/);
        expect(decodeMuxedAccount(address)).toEqual({ accountId, id });
      }),
    );
  });

  it("different IDs on one base never share an address", () => {
    fc.assert(
      fc.property(u64, u64, (a, b) => {
        fc.pre(a !== b);
        expect(encodeMuxedContract(TESTNET_VAULT, a)).not.toBe(encodeMuxedContract(TESTNET_VAULT, b));
      }),
    );
  });

  it("any single-character typo in a W or M address is rejected (the checksum catches it)", () => {
    const fixtures = [...MUXED_CONTRACT_FIXTURES, ...MUXED_ACCOUNT_FIXTURES];
    fc.assert(
      fc.property(fc.constantFrom(...fixtures), fc.nat(), fc.integer({ min: 1, max: 31 }), (fixture, at, shift) => {
        const position = at % fixture.address.length;
        const original = fixture.address.charAt(position);
        const replacement = BASE32.charAt((BASE32.indexOf(original) + shift) % 32);
        const typo = fixture.address.slice(0, position) + replacement + fixture.address.slice(position + 1);
        expect(addressKind(typo)).toBeNull();
      }),
      { numRuns: 2000 },
    );
  });

  it("dropping or adding characters is rejected", () => {
    fc.assert(
      fc.property(fc.constantFrom(...MUXED_CONTRACT_FIXTURES), fc.nat(), (fixture, at) => {
        const position = at % fixture.address.length;
        const dropped = fixture.address.slice(0, position) + fixture.address.slice(position + 1);
        const doubled = fixture.address.slice(0, position + 1) + fixture.address.slice(position);
        expect(addressKind(dropped)).toBeNull();
        expect(addressKind(doubled)).toBeNull();
      }),
    );
  });
});
