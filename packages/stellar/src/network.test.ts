import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { STELLAR_PASSPHRASES as CORE_PASSPHRASES } from "@centrava/core/env";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  MIN_PROTOCOL_VERSION,
  NetworkCheckError,
  type NetworkInfoClient,
  networkConfig,
  rpcOrigin,
  STELLAR_NETWORKS,
  STELLAR_PASSPHRASES,
  verifyNetwork,
} from "./network.js";

const TESTNET = "Test SDF Network ; September 2015";
const MAINNET = "Public Global Stellar Network ; September 2015";

const answering = (passphrase: string, protocolVersion: string | number = "30"): NetworkInfoClient => ({
  getNetwork: async () => ({ passphrase, protocolVersion }),
});
const down: NetworkInfoClient = {
  getNetwork: async () => {
    throw new Error("connect ECONNREFUSED");
  },
};

async function failure(promise: Promise<unknown>): Promise<NetworkCheckError> {
  const error = await promise.then(
    () => undefined,
    (e: unknown) => e,
  );
  expect(error).toBeInstanceOf(NetworkCheckError);
  return error as NetworkCheckError;
}

describe("passphrases", () => {
  it("come from the Stellar SDK and equal the copy core uses for environment validation", () => {
    expect(STELLAR_PASSPHRASES).toEqual(CORE_PASSPHRASES);
    expect(STELLAR_NETWORKS).toEqual(Object.keys(CORE_PASSPHRASES));
  });
});

describe("networkConfig", () => {
  it("uses the official passphrase and the default RPC for each network", () => {
    expect(networkConfig({ network: "testnet" })).toEqual({
      network: "testnet",
      id: "stellar:testnet",
      passphrase: TESTNET,
      rpcUrls: ["https://soroban-testnet.stellar.org"],
      retentionAlertThresholdLedgers: 17_280,
    });
    expect(networkConfig({ network: "local" }).passphrase).toBe("Standalone Network ; February 2017");
  });

  it("has no default RPC for mainnet", () => {
    expect(() => networkConfig({ network: "mainnet" })).toThrow(NetworkCheckError);
    expect(networkConfig({ network: "mainnet", rpcUrls: ["https://rpc.example"] }).passphrase).toBe(MAINNET);
  });
});

describe("verifyNetwork", () => {
  const config = networkConfig({
    network: "testnet",
    rpcUrls: ["https://primary.example/rpc?apiKey=SECRET-KEY", "https://user:pw@fallback.example/v1/SECRET-PATH"],
  });
  const clients = (primary: NetworkInfoClient, fallback: NetworkInfoClient) => (url: string) =>
    url.includes("primary") ? primary : fallback;

  it("passes when every RPC is on the expected network", async () => {
    await expect(verifyNetwork(config, clients(answering(TESTNET), answering(TESTNET, 31)))).resolves.toEqual({
      network: "testnet",
      reachable: [
        { rpc: "https://primary.example", protocolVersion: 30 },
        { rpc: "https://fallback.example", protocolVersion: 31 },
      ],
      unreachable: [],
    });
  });

  it("refuses when any RPC, even a fallback, is on another network", async () => {
    const error = await failure(verifyNetwork(config, clients(answering(TESTNET), answering(MAINNET))));
    expect(error.reason).toBe("passphrase_mismatch");
    expect(error.message).toContain("https://fallback.example");
    expect(error.message).toContain(MAINNET);
  });

  it.each(["29", 29, "thirty", ""])("refuses protocol version %j", async (version) => {
    const error = await failure(verifyNetwork(config, clients(answering(TESTNET, version), answering(TESTNET))));
    expect(error.reason).toBe("protocol_too_old");
    expect(error.message).toContain(String(MIN_PROTOCOL_VERSION));
  });

  it("starts when a fallback is down, and reports it", async () => {
    const result = await verifyNetwork(config, clients(answering(TESTNET), down));
    expect(result.unreachable).toEqual(["https://fallback.example"]);
    expect(result.reachable).toHaveLength(1);
  });

  it("refuses when no RPC answers, keeping the first error as the cause", async () => {
    const error = await failure(verifyNetwork(config, clients(down, down)));
    expect(error.reason).toBe("unreachable");
    expect((error.cause as Error).message).toBe("connect ECONNREFUSED");
  });

  it("never puts API keys, paths or credentials into messages", async () => {
    for (const run of [
      verifyNetwork(config, clients(answering(MAINNET), answering(TESTNET))),
      verifyNetwork(config, clients(down, down)),
    ]) {
      const { message } = await failure(run);
      expect(message).not.toMatch(/SECRET|user:pw|apiKey|\/rpc|\/v1/);
    }
    expect(rpcOrigin("not a url")).toBe("<invalid URL>");
  });
});

describe("verifyNetwork against a mock JSON-RPC server, through the real SDK client", () => {
  let server: Server;
  let url: string;
  let passphrase = "Standalone Network ; February 2017";
  let protocolVersion: number | string = 30;

  beforeAll(async () => {
    server = createServer((request, response) => {
      let body = "";
      request.on("data", (chunk: Buffer) => {
        body += chunk.toString();
      });
      request.on("end", () => {
        const { id, method } = JSON.parse(body) as { id: number; method: string };
        response.setHeader("content-type", "application/json");
        response.end(
          JSON.stringify(
            method === "getNetwork"
              ? { jsonrpc: "2.0", id, result: { passphrase, protocolVersion } }
              : { jsonrpc: "2.0", id, error: { code: -32601, message: "method not found" } },
          ),
        );
      });
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/rpc`;
  });

  afterAll(async () => {
    await new Promise((resolve) => server.close(resolve));
  });

  it("accepts the matching local network", async () => {
    passphrase = "Standalone Network ; February 2017";
    protocolVersion = 30;
    const result = await verifyNetwork(networkConfig({ network: "local", rpcUrls: [url] }));
    expect(result.reachable).toEqual([{ rpc: new URL(url).origin, protocolVersion: 30 }]);
  });

  it("refuses an RPC that is on testnet when local is configured", async () => {
    passphrase = TESTNET;
    const error = await failure(verifyNetwork(networkConfig({ network: "local", rpcUrls: [url] })));
    expect(error.reason).toBe("passphrase_mismatch");
  });

  it("refuses plain http outside the local network (the SDK will not connect)", async () => {
    passphrase = TESTNET;
    const error = await failure(verifyNetwork(networkConfig({ network: "testnet", rpcUrls: [url] })));
    expect(error.reason).toBe("unreachable");
    expect(String((error.cause as Error).message)).toMatch(/insecure|allowHttp/i);
  });
});
