// A fallback RPC may be away while the process starts, so the check at startup says nothing about it.
// These tests use real HTTP servers, as the clients of the RPC sources do.
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { Networks } from "@stellar/stellar-sdk";
import { afterEach, describe, expect, it } from "vitest";
import { CTEST_SAC, VAULT } from "../../test/fixtures/synthetic-events.js";
import { networkConfig } from "../network.js";
import { endOfLedgerCursor } from "./cursor.js";
import { destinationFilter } from "./filters.js";
import { createRpcBalanceReader } from "./rpc-balance-reader.js";
import { createRpcEventSource } from "./rpc-event-source.js";

const servers: Server[] = [];
afterEach(() => {
  for (const server of servers.splice(0)) server.close();
});

/** An RPC on the network with this passphrase, or one that answers 503 to everything. */
async function rpcServer(passphrase: string | null): Promise<{ url: string; methods: string[] }> {
  const methods: string[] = [];
  const server = createServer((request, response) => {
    let text = "";
    request.on("data", (chunk) => {
      text += chunk;
    });
    request.on("end", () => {
      const { id, method } = JSON.parse(text) as { id: unknown; method: string };
      methods.push(method);
      if (passphrase === null) {
        response.writeHead(503).end();
        return;
      }
      const results: Record<string, unknown> = {
        getNetwork: { passphrase, protocolVersion: 30 },
        getHealth: { status: "healthy", latestLedger: 200, oldestLedger: 1, ledgerRetentionWindow: 200 },
        getEvents: { events: [], cursor: endOfLedgerCursor(200), latestLedger: 200, oldestLedger: 1 },
      };
      response.writeHead(200, { "content-type": "application/json" });
      response.end(JSON.stringify({ jsonrpc: "2.0", id, result: results[method] ?? { latestLedger: 200 } }));
    });
  });
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/`, methods };
}

const retry = { sleep: async () => undefined, maxAttempts: 4 };
const configOf = (...rpcUrls: string[]) => networkConfig({ network: "local", rpcUrls });
const PAGE = { filters: [destinationFilter(VAULT)], limit: 10, cursor: endOfLedgerCursor(100) };

describe("an RPC on another network", () => {
  it("never moves the cursor on, although its answers look right", async () => {
    const away = await rpcServer(null);
    const wrong = await rpcServer(Networks.TESTNET);
    const source = createRpcEventSource(configOf(away.url, wrong.url), { retry });
    await expect(source.fetchEvents(PAGE)).rejects.toMatchObject({ name: "ChainSourceError", retryable: true });
    await expect(source.health()).rejects.toMatchObject({ name: "ChainSourceError" });
    expect(wrong.methods).not.toContain("getEvents");
    expect(wrong.methods).not.toContain("getHealth");
  });

  it("is passed over for the next one", async () => {
    const [away, wrong, right] = [
      await rpcServer(null),
      await rpcServer(Networks.TESTNET),
      await rpcServer(Networks.STANDALONE),
    ];
    const source = createRpcEventSource(configOf(away.url, wrong.url, right.url), { retry });
    expect(await source.fetchEvents(PAGE)).toMatchObject({ nextLedger: 201, rpc: new URL(right.url).origin });
  });

  it("is never asked for a balance: another network's answer would look like missing money", async () => {
    const away = await rpcServer(null);
    const wrong = await rpcServer(Networks.TESTNET);
    const reader = createRpcBalanceReader(configOf(away.url, wrong.url), { retry });
    await expect(reader.readBalance({ tokenContractId: CTEST_SAC, holder: VAULT })).rejects.toMatchObject({
      name: "ChainSourceError",
    });
    expect(wrong.methods).not.toContain("simulateTransaction");
  });
});

it("asks each RPC for its network once, not before every call", async () => {
  const right = await rpcServer(Networks.STANDALONE);
  const source = createRpcEventSource(configOf(right.url), { retry });
  await Promise.all([source.fetchEvents(PAGE), source.fetchEvents(PAGE)]);
  await source.health();
  expect(right.methods.filter((method) => method === "getNetwork")).toHaveLength(1);
});
