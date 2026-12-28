import { readFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { Networks, type rpc } from "@stellar/stellar-sdk";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { CTEST_SAC, CTEST_SEP11, SENDER, VAULT } from "../../test/fixtures/synthetic-events.js";
import { networkConfig } from "../network.js";
import { FakeChain, FakeChainSource, fakeTransferEvent } from "../testing/fake-chain.js";
import { endOfLedgerCursor } from "./cursor.js";
import { destinationFilter } from "./filters.js";
import {
  createRpcEventSource,
  type EventsRpcClient,
  type FetchEventsRequest,
  RpcEventSource,
} from "./rpc-event-source.js";

type Recorded = { request: rpc.Api.GetEventsRequest & { startLedger: number }; response: rpc.Api.RawGetEventsResponse };
const recorded = (name: string): Recorded =>
  JSON.parse(readFileSync(new URL(`../../test/fixtures/rpc/${name}`, import.meta.url), "utf8")) as Recorded;

const noWait = { sleep: async () => undefined };
const FILTERS = [destinationFilter(VAULT)];

/** A client that answers getEvents with the given answers in turn (or throws them). */
function scriptedClient(...answers: unknown[]): EventsRpcClient & { requests: rpc.Api.GetEventsRequest[] } {
  const requests: rpc.Api.GetEventsRequest[] = [];
  return {
    requests,
    async _getEvents(request) {
      requests.push(request);
      const answer = answers.shift();
      if (answer instanceof Error || (typeof answer === "object" && answer !== null && "code" in answer)) throw answer;
      return answer as rpc.Api.RawGetEventsResponse;
    },
    async getHealth() {
      const answer = answers.shift();
      if (answer instanceof Error) throw answer;
      return answer as rpc.Api.GetHealthResponse;
    },
  };
}

const sourceWith = (client: EventsRpcClient, retry = {}) =>
  new RpcEventSource("stellar:testnet", [{ origin: "https://rpc.example", client }], { ...noWait, ...retry });

describe("recorded testnet responses (P0)", () => {
  it.each(["p0-t07-getEvents.json", "p0-t08-getEvents.json", "p0-t09-getEvents.json"])(
    "%s becomes a checked page",
    async (name) => {
      const { request, response } = recorded(name);
      const client = scriptedClient(response);
      const page = await sourceWith(client).fetchEvents({
        filters: request.filters,
        limit: request.limit ?? 100,
        startLedger: request.startLedger,
      } as FetchEventsRequest);
      expect(page.events.map((e) => e.eventId)).toEqual(response.events.map((e) => e.id));
      expect(page.events.map((e) => e.valueXdr)).toEqual(response.events.map((e) => e.value)); // evidence kept as received
      expect(page.cursor).toBe(response.cursor);
      expect(page).toMatchObject({
        latestLedger: response.latestLedger,
        oldestLedger: response.oldestLedger,
        duplicatesDropped: 0,
      });
      expect(page.caughtUp).toBe(page.nextLedger > page.latestLedger);
      // The SDK request carries exactly what we asked for.
      expect(client.requests[0]).toMatchObject({ startLedger: request.startLedger, limit: request.limit });
    },
  );

  it("p0-t07 ends caught up (its cursor is the end of the latest ledger)", async () => {
    const { request, response } = recorded("p0-t07-getEvents.json");
    const page = await sourceWith(scriptedClient(response)).fetchEvents({
      filters: request.filters,
      limit: 100,
      startLedger: request.startLedger,
    });
    expect(page).toMatchObject({ nextLedger: 6267573, latestLedger: 6267572, caughtUp: true });
  });

  it("an empty window that did not reach the latest ledger is not caught up (V43)", async () => {
    const answer = {
      events: [],
      cursor: "0000042979737731071-4294967295",
      latestLedger: 17633,
      oldestLedger: 7,
      latestLedgerCloseTime: "1797949587",
      oldestLedgerCloseTime: "1797831216",
    };
    const page = await sourceWith(scriptedClient(answer)).fetchEvents({ filters: FILTERS, limit: 10, startLedger: 7 });
    expect(page).toMatchObject({ events: [], nextLedger: 10007, caughtUp: false });
  });
});

describe("answer checks", () => {
  const { request, response } = recorded("p0-t07-getEvents.json");
  const ask = { filters: request.filters, limit: 100, startLedger: request.startLedger } as FetchEventsRequest;
  const mutate = (change: (copy: rpc.Api.RawGetEventsResponse) => void): rpc.Api.RawGetEventsResponse => {
    const copy = structuredClone(response);
    change(copy);
    return copy;
  };
  const expectInvalid = async (answer: unknown, fetch: FetchEventsRequest = ask) => {
    const client = scriptedClient(answer, answer, answer);
    await expect(sourceWith(client, { maxAttempts: 3 }).fetchEvents(fetch)).rejects.toMatchObject({
      kind: "invalid_response",
    });
    expect(client.requests).toHaveLength(3); // retried: another RPC may answer properly
  };

  it("rejects malformed shapes", async () => {
    await expectInvalid(null);
    await expectInvalid(mutate((c) => Object.assign(c, { cursor: "garbage" })));
    await expectInvalid(mutate((c) => Object.assign(c, { latestLedger: 0 })));
    await expectInvalid(mutate((c) => Object.assign(c, { oldestLedger: c.latestLedger + 1 })));
    await expectInvalid(mutate((c) => Object.assign(c, { events: "nope" })));
    await expectInvalid(mutate((c) => Object.assign(c, { cursor: endOfLedgerCursor(c.latestLedger + 5) })));
  });

  it("rejects malformed events", async () => {
    const first = (change: (e: Record<string, unknown>) => void) =>
      mutate((c) => change(c.events[0] as unknown as Record<string, unknown>));
    await expectInvalid(first((e) => Object.assign(e, { id: "x" })));
    await expectInvalid(first((e) => Object.assign(e, { ledger: (e["ledger"] as number) + 1 })));
    await expectInvalid(first((e) => Object.assign(e, { txHash: "ABC" })));
    await expectInvalid(first((e) => Object.assign(e, { operationIndex: -1 })));
    await expectInvalid(first((e) => Object.assign(e, { operationIndex: 1 }))); // the ID says operation 0
    await expectInvalid(first((e) => Object.assign(e, { value: 5 })));
    await expectInvalid(first((e) => Object.assign(e, { topic: [1] })));
    await expectInvalid(first((e) => Object.assign(e, { contractId: undefined })));
  });

  it("rejects answers out of chain order, beyond the cursor, before the start, or over the limit", async () => {
    await expectInvalid(mutate((c) => c.events.reverse()));
    await expectInvalid(mutate((c) => Object.assign(c, { cursor: c.events[2]?.id })));
    await expectInvalid({ ...response }, {
      ...ask,
      startLedger: response.events[1]?.ledger ?? 0,
    } as FetchEventsRequest);
    await expectInvalid(response, { ...ask, limit: 5 } as FetchEventsRequest);
  });

  it("rejects a cursor that moves backwards (a reset or a broken node)", async () => {
    const later = response.events[3]?.id ?? "";
    await expectInvalid(
      { ...response, events: [], cursor: response.events[1]?.id },
      { filters: request.filters, limit: 100, cursor: later },
    );
  });

  it("drops events it already has (at or before the cursor, or repeated) and counts them", async () => {
    const cursor = response.events[2]?.id ?? "";
    const repeated = mutate((c) => c.events.splice(5, 0, structuredClone(c.events[4] as rpc.Api.RawEventResponse)));
    const page = await sourceWith(scriptedClient(repeated)).fetchEvents({
      filters: request.filters,
      limit: 100,
      cursor,
    });
    expect(page.events.map((e) => e.eventId)).toEqual(response.events.slice(3).map((e) => e.id));
    expect(page.duplicatesDropped).toBe(4); // three at or before the cursor, one repeat
  });
});

describe("requests", () => {
  it("are checked before anything is sent", async () => {
    const client = scriptedClient();
    const source = sourceWith(client);
    const f = FILTERS[0] as NonNullable<(typeof FILTERS)[0]>;
    const bad: unknown[] = [
      { filters: [], limit: 10, startLedger: 1 },
      { filters: [f, f, f, f, f, f], limit: 10, startLedger: 1 },
      { filters: FILTERS, limit: 0, startLedger: 1 },
      { filters: FILTERS, limit: 10_001, startLedger: 1 },
      { filters: FILTERS, limit: 10 },
      { filters: FILTERS, limit: 10, startLedger: 1, cursor: endOfLedgerCursor(1) },
      { filters: FILTERS, limit: 10, startLedger: 0 },
      { filters: FILTERS, limit: 10, cursor: "garbage" },
    ];
    for (const request of bad) {
      await expect(source.fetchEvents(request as FetchEventsRequest)).rejects.toMatchObject({
        kind: "invalid_request",
      });
    }
    expect(client.requests).toHaveLength(0);
  });
});

describe("failover and fatal errors", () => {
  const healthy = { status: "healthy", latestLedger: 100, oldestLedger: 1, ledgerRetentionWindow: 120960 };

  it("moves to the fallback RPC when the primary is unavailable", async () => {
    const primary = scriptedClient(new Error("timeout of 10000ms exceeded"));
    const fallback = scriptedClient(healthy);
    const source = new RpcEventSource(
      "stellar:testnet",
      [
        { origin: "https://primary.example", client: primary },
        { origin: "https://fallback.example", client: fallback },
      ],
      noWait,
    );
    await expect(source.health()).resolves.toEqual({
      latestLedger: 100,
      oldestLedger: 1,
      rpc: "https://fallback.example",
    });
  });

  it("stops at once on a retention gap, without trying the fallback", async () => {
    const gap = { code: -32600, message: "startLedger must be within the ledger range: 500 - 900" };
    const primary = scriptedClient(gap);
    const fallback = scriptedClient();
    const source = new RpcEventSource(
      "stellar:testnet",
      [
        { origin: "https://primary.example", client: primary },
        { origin: "https://fallback.example", client: fallback },
      ],
      noWait,
    );
    await expect(
      source.fetchEvents({ filters: FILTERS, limit: 10, cursor: endOfLedgerCursor(100) }),
    ).rejects.toMatchObject({
      kind: "retention_gap",
      details: { requestedLedger: 101, oldestLedger: 500, latestLedger: 900, rpc: "https://primary.example" },
    });
    expect(fallback.requests).toHaveLength(0);
  });

  it("checks health answers", async () => {
    await expect(
      sourceWith(scriptedClient({ ...healthy, status: "unhealthy" }), { maxAttempts: 1 }).health(),
    ).rejects.toMatchObject({
      kind: "unavailable",
    });
    await expect(
      sourceWith(scriptedClient({ ...healthy, oldestLedger: 200 }), { maxAttempts: 1 }).health(),
    ).rejects.toMatchObject({
      kind: "invalid_response",
    });
    await expect(sourceWith(scriptedClient({ status: "healthy" }), { maxAttempts: 1 }).health()).rejects.toMatchObject({
      kind: "invalid_response",
    });
  });

  it("needs at least one endpoint", () => {
    expect(() => new RpcEventSource("stellar:testnet", [])).toThrow(RangeError);
  });
});

describe("through the real SDK over HTTP (JSON-RPC server backed by a FakeChain)", () => {
  let server: Server;
  let url: string;
  let httpStatus: number | null = null;
  const chain = new FakeChain({ latestLedger: 30_000 });

  beforeAll(async () => {
    for (let ledger = 100; ledger <= 25_000; ledger += 700) {
      chain.addEvents(
        fakeTransferEvent({
          ledger,
          contractId: CTEST_SAC,
          from: SENDER,
          to: VAULT,
          amount: BigInt(ledger),
          routingId: 1001n,
          sep11Asset: CTEST_SEP11,
        }),
      );
    }
    server = createServer((req, res) => {
      let body = "";
      req.on("data", (chunk: Buffer) => {
        body += chunk.toString();
      });
      req.on("end", () => {
        if (httpStatus !== null) {
          res.writeHead(httpStatus, { "retry-after": "2" }).end("busy");
          httpStatus = null;
          return;
        }
        const { id, method, params } = JSON.parse(body) as {
          id: number;
          method: string;
          params: Record<string, unknown>;
        };
        const respond = (payload: object) =>
          res
            .writeHead(200, { "content-type": "application/json" })
            .end(JSON.stringify({ jsonrpc: "2.0", id, ...payload }));
        if (method === "getNetwork") {
          respond({ result: { passphrase: Networks.STANDALONE, protocolVersion: 30 } });
          return;
        }
        const call =
          method === "getHealth"
            ? chain.getHealth()
            : chain._getEvents({
                filters: params["filters"],
                ...(params["startLedger"] === undefined ? {} : { startLedger: params["startLedger"] }),
                ...((params["pagination"] as Record<string, unknown>) ?? {}),
              } as rpc.Api.GetEventsRequest);
        call.then((result) => respond({ result })).catch((error: unknown) => respond({ error }));
      });
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/rpc/SECRET-KEY-IN-PATH`;
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  const httpSource = () =>
    createRpcEventSource(networkConfig({ network: "local", rpcUrls: [url] }), { retry: { ...noWait, maxAttempts: 2 } });

  it("pages through 30,000 ledgers in 10,000-ledger windows and gets every event once", async () => {
    const source = httpSource();
    const seen: string[] = [];
    let page = await source.fetchEvents({ filters: FILTERS, limit: 1000, startLedger: 1 });
    seen.push(...page.events.map((e) => e.eventId));
    let requests = 1;
    while (!page.caughtUp) {
      page = await source.fetchEvents({ filters: FILTERS, limit: 1000, cursor: page.cursor });
      seen.push(...page.events.map((e) => e.eventId));
      requests++;
    }
    expect(requests).toBe(3);
    expect(seen).toHaveLength(36);
    expect(new Set(seen).size).toBe(36);
    expect(page.nextLedger).toBe(30_001);
  });

  it("gives the same pages as the FakeChainSource on the same chain", async () => {
    const direct = new FakeChainSource(chain);
    const request = { filters: FILTERS, limit: 5, startLedger: 1 } as const;
    const overHttp = await httpSource().fetchEvents(request);
    const inProcess = await direct.fetchEvents(request);
    expect({ ...overHttp, rpc: "" }).toEqual({ ...inProcess, rpc: "" });
  });

  it("classifies a JSON-RPC range error from the server as a retention gap", async () => {
    await expect(
      httpSource().fetchEvents({ filters: FILTERS, limit: 10, startLedger: 1 } as FetchEventsRequest),
    ).resolves.toBeDefined();
    chain.pruneBefore(5_000);
    await expect(
      httpSource().fetchEvents({ filters: FILTERS, limit: 10, cursor: endOfLedgerCursor(100) }),
    ).rejects.toMatchObject({
      kind: "retention_gap",
      details: { oldestLedger: 5_000 },
    });
  });

  it("retries an HTTP 503 with Retry-After, and never puts the URL path in errors", async () => {
    httpStatus = 503;
    const health = await httpSource().health();
    expect(health.rpc).toBe(new URL(url).origin);
    httpStatus = 401;
    const error: Error = await httpSource()
      .health()
      .then(
        () => new Error("expected a rejection"),
        (e: unknown) => e as Error,
      );
    expect(error).toMatchObject({ kind: "rejected" });
    expect(`${error.message} ${JSON.stringify((error as { details?: unknown }).details)}`).not.toContain("SECRET-KEY");
  });
});
