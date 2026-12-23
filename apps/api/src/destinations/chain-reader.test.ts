import { networkConfig } from "@centrava/stellar";
import { describe, expect, it } from "vitest";
import { ApiError } from "../http/api-error.js";
import { networkOf, type ProbeClient, RpcChainReader } from "./chain-reader.js";

const config = networkConfig({
  network: "testnet",
  rpcUrls: ["https://primary.example/rpc?apiKey=secret", "https://fallback.example/rpc"],
});
const CONTRACT = "CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC";

/** A client whose ledger-entry lookup finds nothing (`not_found`), or fails as told. */
function client(options: { passphrase?: string; fails?: boolean; ledger?: number }, calls: string[]): ProbeClient {
  return {
    getNetwork: async () => {
      calls.push("getNetwork");
      if (options.fails === true) throw new Error("connect ECONNREFUSED");
      return { passphrase: options.passphrase ?? config.passphrase, protocolVersion: 30 };
    },
    getLatestLedger: async () => {
      calls.push("getLatestLedger");
      return { sequence: options.ledger ?? 4242 };
    },
    getLedgerEntries: (async () => {
      calls.push("getLedgerEntries");
      return { entries: [], latestLedger: options.ledger ?? 4242 };
    }) as unknown as ProbeClient["getLedgerEntries"],
  };
}

describe("RpcChainReader", () => {
  it("reads the latest ledger before the contract, and checks the network once per server", async () => {
    const calls: string[] = [];
    const reader = new RpcChainReader(config, () => client({}, calls));
    expect(await reader.probeContract(CONTRACT)).toEqual({
      latestLedger: 4242,
      executable: { kind: "not_found", wasmHash: null },
    });
    await reader.probeContract(CONTRACT);
    expect(calls).toEqual(["getNetwork", "getLatestLedger", "getLedgerEntries", "getLatestLedger", "getLedgerEntries"]);
  });

  it("falls back to the next server when one fails", async () => {
    const reader = new RpcChainReader(config, (url) =>
      client(url.startsWith("https://primary") ? { fails: true } : { ledger: 77 }, []),
    );
    expect((await reader.probeContract(CONTRACT)).latestLedger).toBe(77);
  });

  it("never uses a server on another network", async () => {
    const reader = new RpcChainReader(config, () =>
      client({ passphrase: "Public Global Stellar Network ; September 2015" }, []),
    );
    const error = await reader.probeContract(CONTRACT).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(ApiError);
    expect((error as ApiError).code).toBe("service_unavailable");
  });

  it("answers service_unavailable when no server answers", async () => {
    const reader = new RpcChainReader(config, () => client({ fails: true }, []));
    await expect(reader.probeContract(CONTRACT)).rejects.toMatchObject({ code: "service_unavailable" });
  });

  it("reads the latest ledger alone, with the same fallback, and null when no server answers", async () => {
    const calls: string[] = [];
    const reader = new RpcChainReader(config, (url) =>
      client(url.startsWith("https://primary") ? { fails: true } : { ledger: 91 }, calls),
    );
    expect(await reader.readLatestLedger()).toBe(91);
    expect(calls).toEqual(["getNetwork", "getNetwork", "getLatestLedger"]);
    expect(await new RpcChainReader(config, () => client({ fails: true }, [])).readLatestLedger()).toBeNull();
    const wrongNetwork = new RpcChainReader(config, () =>
      client({ passphrase: "Public Global Stellar Network ; September 2015" }, []),
    );
    expect(await wrongNetwork.readLatestLedger()).toBeNull();
  });
});

describe("networkOf", () => {
  it("serves the testnet environment from a testnet or local server, never mainnet", () => {
    expect(networkOf({ networkId: "stellar:testnet" }, "testnet")).toBe("stellar:testnet");
    expect(networkOf({ networkId: "stellar:local" }, "testnet")).toBe("stellar:local");
    expect(() => networkOf({ networkId: "stellar:local" }, "mainnet")).toThrow(/testnet environment only/);
    expect(() => networkOf({ networkId: "stellar:mainnet" }, "testnet")).toThrow(/mainnet environment only/);
  });
});
