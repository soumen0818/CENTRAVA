import { createHash } from "node:crypto";
import { DomainError } from "@centrava/core";
import { Address, Contract, Keypair, Networks, type rpc, StrKey, xdr } from "@stellar/stellar-sdk";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { CTEST_ISSUER, SAC_FIXTURES, TESTNET_XLM_LOOKALIKE_CONTRACT_ID } from "../../test/fixtures/sac-ids.js";
import {
  type ClassicAsset,
  classicAsset,
  contractExecutable,
  contractExecutableKind,
  deriveSacContractId,
  isNativeLookalike,
  type LedgerEntriesClient,
  nativeAsset,
  parseSep11Asset,
  sep11String,
  verifySacContractId,
} from "./stellar-asset-contract.js";

const TESTNET_XLM = "CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC";
const TESTNET_CTEST = "CCWBO6JZ77QHNHYNHMP7QP5XYH6MGYXXMSEYAIR4LMGF32PVFVUDB3P2";
const CTEST = classicAsset("CTEST", CTEST_ISSUER);

/**
 * Independent re-implementation of the SAC ID hash from the XDR definitions, without the SDK's
 * Asset class: sha256 of HashIdPreimage { ENVELOPE_TYPE_CONTRACT_ID (8), networkID,
 * CONTRACT_ID_PREIMAGE_FROM_ASSET (1), Asset }. If the SDK and this ever disagree, one is wrong.
 */
function referenceSacId(asset: ClassicAsset, passphrase: string): string {
  const sha256 = (data: Uint8Array) => createHash("sha256").update(data).digest();
  const int32 = (value: number) => {
    const out = Buffer.alloc(4);
    out.writeInt32BE(value);
    return out;
  };
  let assetXdr: Buffer;
  if (asset.kind === "sac_native") {
    assetXdr = int32(0); // ASSET_TYPE_NATIVE
  } else {
    const width = asset.code.length <= 4 ? 4 : 12; // alphanum4 or alphanum12, zero padded
    const code = Buffer.alloc(width);
    code.write(asset.code, "ascii");
    assetXdr = Buffer.concat([
      int32(width === 4 ? 1 : 2),
      code,
      int32(0), // PUBLIC_KEY_TYPE_ED25519
      Buffer.from(StrKey.decodeEd25519PublicKey(asset.issuer)),
    ]);
  }
  const preimage = Buffer.concat([int32(8), sha256(Buffer.from(passphrase, "utf8")), int32(1), assetXdr]);
  return StrKey.encodeContract(sha256(preimage));
}

function refusal(fn: () => unknown, reason: string): DomainError {
  try {
    fn();
  } catch (error) {
    expect(error).toBeInstanceOf(DomainError);
    expect((error as DomainError).code).toBe("validation_failed");
    expect((error as DomainError).details["reason"]).toBe(reason);
    return error as DomainError;
  }
  throw new Error("expected a refusal");
}

describe("deriveSacContractId", () => {
  it.each(SAC_FIXTURES)("$label ($source) derives the golden ID", (f) => {
    const asset = parseSep11Asset(f.asset);
    expect(deriveSacContractId(asset, f.passphrase)).toBe(f.contractId);
    expect(referenceSacId(asset, f.passphrase)).toBe(f.contractId);
  });

  it("agrees with the independent hash for any asset on any network", () => {
    const code = fc.stringMatching(/^[A-Za-z0-9]{1,12}$/);
    const issuer = fc.uint8Array({ minLength: 32, maxLength: 32 }).map((key) => StrKey.encodeEd25519PublicKey(key));
    const passphrase = fc.constantFrom(Networks.TESTNET, Networks.STANDALONE, Networks.PUBLIC, Networks.FUTURENET);
    fc.assert(
      fc.property(code, issuer, passphrase, (c, i, p) => {
        const asset = classicAsset(c, i);
        expect(deriveSacContractId(asset, p)).toBe(referenceSacId(asset, p));
      }),
      { numRuns: 300 },
    );
  });

  it("gives every network its own ID for the same asset", () => {
    const ids = [Networks.TESTNET, Networks.STANDALONE, Networks.PUBLIC].map((p) => deriveSacContractId(CTEST, p));
    expect(new Set(ids).size).toBe(3);
  });

  it("treats asset codes as case-sensitive", () => {
    const lower = classicAsset("ctest", CTEST_ISSUER);
    expect(deriveSacContractId(lower, Networks.TESTNET)).not.toBe(TESTNET_CTEST);
  });

  it("never turns a credit asset named XLM into native XLM", () => {
    const lookalike = classicAsset("XLM", CTEST_ISSUER);
    expect(deriveSacContractId(lookalike, Networks.TESTNET)).toBe(TESTNET_XLM_LOOKALIKE_CONTRACT_ID);
    expect(deriveSacContractId(lookalike, Networks.TESTNET)).not.toBe(TESTNET_XLM);
    expect(deriveSacContractId(classicAsset("xlm", CTEST_ISSUER), Networks.TESTNET)).not.toBe(TESTNET_XLM);
  });

  it("refuses an empty passphrase", () => {
    refusal(() => deriveSacContractId(CTEST, ""), "invalid_passphrase");
  });

  it("re-checks a credit asset built by hand around the constructor", () => {
    const forged = { kind: "sac_classic", code: "BAD CODE", issuer: CTEST_ISSUER } as const;
    refusal(() => deriveSacContractId(forged, Networks.TESTNET), "invalid_code");
  });
});

describe("verifySacContractId", () => {
  it("accepts the official SAC", () => {
    expect(verifySacContractId(CTEST, TESTNET_CTEST, Networks.TESTNET)).toEqual({ ok: true, value: TESTNET_CTEST });
    expect(verifySacContractId(nativeAsset(), TESTNET_XLM, Networks.TESTNET)).toEqual({ ok: true, value: TESTNET_XLM });
  });

  it("refuses any other contract and says which ID was expected", () => {
    const fake = StrKey.encodeContract(new Uint8Array(32).fill(7));
    expect(verifySacContractId(CTEST, fake, Networks.TESTNET)).toEqual({
      ok: false,
      error: { reason: "contract_id_mismatch", expectedContractId: TESTNET_CTEST },
    });
  });

  it("refuses the right asset's SAC from another network (wrong-network defence)", () => {
    const localCtest = deriveSacContractId(CTEST, Networks.STANDALONE);
    expect(verifySacContractId(CTEST, localCtest, Networks.TESTNET).ok).toBe(false);
  });

  it("refuses another asset's real SAC (XLM's contract offered as CTEST)", () => {
    expect(verifySacContractId(CTEST, TESTNET_XLM, Networks.TESTNET).ok).toBe(false);
    expect(verifySacContractId(nativeAsset(), TESTNET_XLM_LOOKALIKE_CONTRACT_ID, Networks.TESTNET).ok).toBe(false);
  });

  it("throws on a contract ID that is not a C… address", () => {
    for (const bad of [CTEST_ISSUER, "", TESTNET_CTEST.toLowerCase(), `${TESTNET_CTEST} `]) {
      refusal(() => verifySacContractId(CTEST, bad, Networks.TESTNET), "invalid_contract_id");
    }
  });
});

describe("assets and SEP-11 strings", () => {
  it("round-trips native and credit assets", () => {
    expect(parseSep11Asset("native")).toEqual({ kind: "sac_native" });
    expect(parseSep11Asset(`CTEST:${CTEST_ISSUER}`)).toEqual({
      kind: "sac_classic",
      code: "CTEST",
      issuer: CTEST_ISSUER,
    });
    for (const text of ["native", `CTEST:${CTEST_ISSUER}`, `A:${CTEST_ISSUER}`, `LONGCODE12AB:${CTEST_ISSUER}`]) {
      expect(sep11String(parseSep11Asset(text))).toBe(text);
    }
  });

  it("refuses malformed SEP-11 strings", () => {
    const bad = [
      "",
      "Native",
      "NATIVE",
      " native",
      "XLM",
      "CTEST",
      `CTEST:${CTEST_ISSUER}:extra`,
      `:${CTEST_ISSUER}`,
      "CTEST:",
      `CTEST ${CTEST_ISSUER}`,
      `${"A".repeat(13)}:${CTEST_ISSUER}`,
      `C-TEST:${CTEST_ISSUER}`,
      `CTEST:${CTEST_ISSUER.toLowerCase()}`,
      `CTEST:${TESTNET_CTEST}`, // a contract is not an issuer
      "x".repeat(10_000),
    ];
    for (const text of bad) {
      expect(() => parseSep11Asset(text)).toThrow(DomainError);
    }
  });

  it("refuses bad codes and issuers without repeating the input", () => {
    const seed = Keypair.random().secret();
    const error = refusal(() => classicAsset("CTEST", seed), "invalid_issuer");
    expect(`${error.message} ${JSON.stringify(error.details)}`).not.toContain(seed);
    for (const code of ["", "ABCDEFGHIJKLM", "US DC", "ÜSDC", "US\u0000"])
      refusal(() => classicAsset(code, CTEST_ISSUER), "invalid_code");
  });

  it("flags credit assets that look like XLM", () => {
    expect(isNativeLookalike(nativeAsset())).toBe(false);
    expect(isNativeLookalike(CTEST)).toBe(false);
    for (const code of ["XLM", "xlm", "Xlm"]) expect(isNativeLookalike(classicAsset(code, CTEST_ISSUER))).toBe(true);
    expect(isNativeLookalike(classicAsset("XLMM", CTEST_ISSUER))).toBe(false);
  });
});

describe("contractExecutableKind", () => {
  /** A real XDR contract instance entry, as getLedgerEntries returns it. */
  function instanceEntry(contractId: string, executable: xdr.ContractExecutable): rpc.Api.LedgerEntryResult {
    const instance = new xdr.ScContractInstance({ executable, storage: null });
    return {
      key: new Contract(contractId).getFootprint(),
      val: xdr.LedgerEntryData.contractData(
        new xdr.ContractDataEntry({
          ext: xdr.ExtensionPoint.v0(),
          contract: new Address(contractId).toScAddress(),
          key: xdr.ScVal.scvLedgerKeyContractInstance(),
          durability: xdr.ContractDataDurability.persistent,
          val: xdr.ScVal.scvContractInstance(instance),
        }),
      ),
    };
  }

  function fakeClient(entries: rpc.Api.LedgerEntryResult[], asked: xdr.LedgerKey[][] = []): LedgerEntriesClient {
    return {
      getLedgerEntries: async (...keys) => {
        asked.push(keys);
        return { entries, latestLedger: 1000 };
      },
    };
  }

  it("recognises a Stellar Asset Contract, asking for exactly that contract's instance", async () => {
    const asked: xdr.LedgerKey[][] = [];
    const client = fakeClient(
      [instanceEntry(TESTNET_CTEST, xdr.ContractExecutable.contractExecutableStellarAsset())],
      asked,
    );
    await expect(contractExecutableKind(client, TESTNET_CTEST)).resolves.toBe("stellar_asset");
    expect(asked).toHaveLength(1);
    expect(asked[0]?.map((k) => k.toXdr("base64"))).toEqual([
      new Contract(TESTNET_CTEST).getFootprint().toXdr("base64"),
    ]);
  });

  it("returns the Wasm hash of a custom contract, and none for a SAC", async () => {
    const hash = new Uint8Array(32).map((_, i) => i);
    const wasm = xdr.ContractExecutable.contractExecutableWasm(hash);
    await expect(contractExecutable(fakeClient([instanceEntry(TESTNET_CTEST, wasm)]), TESTNET_CTEST)).resolves.toEqual({
      kind: "wasm",
      wasmHash: "000102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f",
    });
    const sac = xdr.ContractExecutable.contractExecutableStellarAsset();
    await expect(contractExecutable(fakeClient([instanceEntry(TESTNET_CTEST, sac)]), TESTNET_CTEST)).resolves.toEqual({
      kind: "stellar_asset",
      wasmHash: null,
    });
    await expect(contractExecutable(fakeClient([]), TESTNET_CTEST)).resolves.toEqual({
      kind: "not_found",
      wasmHash: null,
    });
  });

  it("reports custom (Wasm) contracts, which are never SACs", async () => {
    const wasm = xdr.ContractExecutable.contractExecutableWasm(new Uint8Array(32).fill(1));
    await expect(contractExecutableKind(fakeClient([instanceEntry(TESTNET_CTEST, wasm)]), TESTNET_CTEST)).resolves.toBe(
      "wasm",
    );
  });

  it("reports nothing deployed", async () => {
    await expect(contractExecutableKind(fakeClient([]), TESTNET_CTEST)).resolves.toBe("not_found");
  });

  it("refuses an answer about a different contract", async () => {
    const other = instanceEntry(TESTNET_XLM, xdr.ContractExecutable.contractExecutableStellarAsset());
    await expect(contractExecutableKind(fakeClient([other]), TESTNET_CTEST)).rejects.toMatchObject({
      code: "invariant_violation",
    });
  });

  it("refuses answers that are not exactly one contract instance", async () => {
    const sac = instanceEntry(TESTNET_CTEST, xdr.ContractExecutable.contractExecutableStellarAsset());
    await expect(contractExecutableKind(fakeClient([sac, sac]), TESTNET_CTEST)).rejects.toMatchObject({
      code: "invariant_violation",
    });
    const notInstance: rpc.Api.LedgerEntryResult = {
      ...sac,
      val: xdr.LedgerEntryData.contractData(
        new xdr.ContractDataEntry({
          ext: xdr.ExtensionPoint.v0(),
          contract: new Address(TESTNET_CTEST).toScAddress(),
          key: xdr.ScVal.scvLedgerKeyContractInstance(),
          durability: xdr.ContractDataDurability.persistent,
          val: xdr.ScVal.scvU32(1),
        }),
      ),
    };
    await expect(contractExecutableKind(fakeClient([notInstance]), TESTNET_CTEST)).rejects.toMatchObject({
      code: "invariant_violation",
    });
  });

  it("passes network errors on unchanged", async () => {
    const client: LedgerEntriesClient = {
      getLedgerEntries: async () => {
        throw new Error("socket hang up");
      },
    };
    await expect(contractExecutableKind(client, TESTNET_CTEST)).rejects.toThrow("socket hang up");
  });

  it("refuses a contract ID that is not a C… address before calling the RPC", async () => {
    const asked: xdr.LedgerKey[][] = [];
    await expect(contractExecutableKind(fakeClient([], asked), CTEST_ISSUER)).rejects.toMatchObject({
      details: { reason: "invalid_contract_id" },
    });
    expect(asked).toHaveLength(0);
  });
});
