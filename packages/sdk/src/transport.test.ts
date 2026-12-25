import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type Answer, fakeApi, json, KEY, problem } from "../test/fake-api.js";
import {
  ApiError,
  AuthenticationError,
  type Centrava,
  ConflictError,
  ConnectionError,
  InvalidRequestError,
  NotFoundError,
  PermissionError,
  RateLimitError,
  TimeoutError,
} from "./index.js";

const customer = { id: "cus_1", object: "customer" };
const lost = new TypeError("fetch failed");

beforeEach(() => vi.useFakeTimers());
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

/** Runs a call to its end, skipping every wait. */
async function run<T>(call: Promise<T>): Promise<T | Error> {
  const settled = call.catch((error: Error) => error);
  await vi.runAllTimersAsync();
  return settled;
}

const read = (c: Centrava) => c.customers.get("cus_1");
const createCustomer = (c: Centrava) => c.customers.create({ external_ref: "u" });
const createEndpoint = (c: Centrava) => c.webhookEndpoints.create({ url: "https://x.example" });

describe("retries", () => {
  const attempts = async (call: (c: Centrava) => Promise<unknown>, ...answers: Answer[]) => {
    const { centrava, requests } = fakeApi(answers);
    const result = await run(call(centrava));
    return { requests, result };
  };

  it.each([
    ["a lost connection", lost],
    ["500", problem(500, "internal_error")],
    ["503", problem(503, "service_unavailable")],
    ["a proxy's 502 page", new Response("<html>", { status: 502 })],
    ["429", problem(429, "rate_limited", { "retry-after": "1" })],
    ["408", new Response("", { status: 408 })],
  ])("repeats a read after %s", async (_, failure) => {
    const { requests, result } = await attempts(read, failure, json(customer));
    expect(requests).toHaveLength(2);
    expect(result).toEqual(customer);
  });

  it("gives up after 2 retries, with the last error", async () => {
    const { requests, result } = await attempts(read, problem(503, "service_unavailable"));
    expect(requests).toHaveLength(3);
    expect(result).toBeInstanceOf(ApiError);
    expect(result).toMatchObject({ status: 503, code: "service_unavailable" });
  });

  it("sends the same idempotency key and body every time, and a new key per call", async () => {
    const { centrava, requests } = fakeApi([lost, problem(500, "internal_error"), json(customer, 201)]);
    await run(createCustomer(centrava));
    await run(createCustomer(centrava));
    const keys = requests.map((request) => request.headers.get("idempotency-key"));
    expect(keys[0]).toMatch(/^"[0-9a-f-]{36}"$/);
    expect(keys.slice(0, 3)).toEqual([keys[0], keys[0], keys[0]]);
    expect(keys[3]).not.toBe(keys[0]);
    expect(await requests[2]?.json()).toEqual({ external_ref: "u" });
  });

  it("waits for the first attempt when the API says it is still running", async () => {
    const { requests, result } = await attempts(
      createCustomer,
      lost,
      problem(409, "idempotency_request_in_progress"),
      json(customer, 201),
    );
    expect(requests).toHaveLength(3);
    expect(result).toEqual(customer);
  });

  it("never repeats a POST without a key after a lost answer: it may have worked", async () => {
    for (const failure of [lost, problem(500, "internal_error"), new Response("", { status: 504 })]) {
      const { requests, result } = await attempts(createEndpoint, failure, json({ object: "webhook_endpoint" }, 201));
      expect(requests).toHaveLength(1);
      expect(requests[0]?.headers.has("idempotency-key")).toBe(false);
      expect(result).toBeInstanceOf(Error);
    }
    // A 429 was refused before anything happened, so repeating is safe.
    expect((await attempts(createEndpoint, problem(429, "rate_limited"), json({ object: "x" }))).requests).toHaveLength(
      2,
    );
  });

  it.each([400, 401, 403, 404, 409, 422])("does not repeat a refusal (%i)", async (status) => {
    expect((await attempts(read, problem(status, "x"))).requests).toHaveLength(1);
  });

  it("waits as long as Retry-After says, and longer each time without it", async () => {
    vi.spyOn(Math, "random").mockReturnValue(1);
    const at: number[] = [];
    const answer = (response: Response) => () => {
      at.push(Date.now());
      return response;
    };
    const { centrava } = fakeApi([
      answer(problem(429, "rate_limited", { "retry-after": "7" })),
      answer(problem(503, "service_unavailable")),
      answer(json(customer)),
    ]);
    await run(read(centrava));
    expect(at.map((time) => time - (at[0] as number))).toEqual([0, 7_500, 8_500]);
  });

  it("gives up at once when asked to wait more than a minute, and says how long", async () => {
    const { requests, result } = await attempts(read, problem(429, "rate_limited", { "retry-after": "3600" }));
    expect(requests).toHaveLength(1);
    expect(result).toMatchObject({ retryAfterSeconds: 3600 });
  });

  it("can be turned off for one call", async () => {
    const { centrava, requests } = fakeApi([lost]);
    await run(centrava.customers.get("cus_1", { maxRetries: 0 }));
    expect(requests).toHaveLength(1);
  });
});

describe("timeouts and cancelling", () => {
  /** Never answers, but stops when cancelled, like the real fetch. */
  const silent = (request: Request) =>
    new Promise<Response>((_, reject) => {
      request.signal.addEventListener("abort", () => reject(request.signal.reason));
    });

  it("gives each attempt its own time, then throws TimeoutError", async () => {
    const { centrava, requests } = fakeApi([silent, silent, json(customer)], { timeoutMs: 1_000 });
    expect(await run(read(centrava))).toEqual(customer);
    expect(requests).toHaveLength(3);
    const failed = fakeApi([silent], { timeoutMs: 1_000, maxRetries: 0 });
    const error = await run(read(failed.centrava));
    expect(error).toBeInstanceOf(TimeoutError);
    expect(error).toBeInstanceOf(ConnectionError);
  });

  it("a caller can cancel the request, and the wait before a retry", async () => {
    const reason = new Error("shutting down");
    for (const answer of [silent, lost]) {
      const { centrava, requests } = fakeApi([answer]);
      const controller = new AbortController();
      const call = centrava.customers.get("cus_1", { signal: controller.signal }).catch((error: unknown) => error);
      await vi.advanceTimersByTimeAsync(10);
      controller.abort(reason);
      expect(await call).toBe(reason);
      await vi.runAllTimersAsync();
      expect(requests).toHaveLength(1);
      expect(vi.getTimerCount()).toBe(0);
    }
  });

  it("a request cancelled beforehand is not sent", async () => {
    const { centrava, requests } = fakeApi([json(customer)]);
    await expect(centrava.customers.get("cus_1", { signal: AbortSignal.abort() })).rejects.toThrow();
    expect(requests).toHaveLength(0);
  });
});

describe("errors", () => {
  it.each([
    [400, InvalidRequestError],
    [401, AuthenticationError],
    [403, PermissionError],
    [404, NotFoundError],
    [409, ConflictError],
    [422, InvalidRequestError],
    [429, RateLimitError],
    [418, ApiError],
  ])("%i has its own class, code and request ID", async (status, type) => {
    const { centrava } = fakeApi([problem(status, "some_code")], { maxRetries: 0 });
    const error = (await run(read(centrava))) as ApiError;
    expect(error).toBeInstanceOf(type);
    expect(error.name).toBe(type.name);
    expect(error).toMatchObject({ status, code: "some_code", requestId: "req_1", problem: { status } });
    expect(error.message).toBe("What went wrong. (some_code, request req_1)");
  });

  it("names the fields that are wrong", async () => {
    const errors = [{ field: "body.external_ref", code: "required", message: "Required" }];
    const body = { code: "validation_failed", detail: "1 field failed.", request_id: "req_1", errors };
    const { centrava } = fakeApi([json(body, 400)]);
    expect(((await run(createCustomer(centrava))) as Error).message).toContain("body.external_ref: Required");
  });

  it("says when the answer is not from Centrava, without quoting it", async () => {
    const html = "<html>internal host name</html>";
    const refused = fakeApi([new Response(html, { status: 403 })]);
    const error = (await run(read(refused.centrava))) as ApiError;
    expect(error).toMatchObject({ status: 403, code: null, problem: null, requestId: null });
    expect(error.message).toBe("HTTP 403 without a Centrava error document");

    const moved = fakeApi([new Response(null, { status: 301, headers: { location: "https://elsewhere.example" } })]);
    expect(((await run(read(moved.centrava))) as Error).message).toContain("is baseUrl the API's own address?");

    // 200 with a login page, or JSON of something else, must never pass for a record.
    for (const body of [html, "{}", '"text"', "null", '{"object":"customer","id":']) {
      const wrong = fakeApi([new Response(body)], { maxRetries: 0 });
      const found = await run(read(wrong.centrava));
      expect(found, body).toBeInstanceOf(ConnectionError);
      expect((found as Error).cause).toBeUndefined();
    }
  });

  it("never contain the API key", async () => {
    for (const answer of [lost, problem(401, "unauthenticated")]) {
      const { centrava } = fakeApi([answer], { maxRetries: 0 });
      const { inspect } = await import("node:util");
      expect(inspect(await run(read(centrava)), { depth: 10, showHidden: true })).not.toContain(KEY);
    }
  });
});

describe("answers", () => {
  it("carry the request ID and replay mark, out of the way of logs and JSON", async () => {
    const { centrava } = fakeApi([json(customer, 201, { "idempotent-replayed": "true" })]);
    const created = await createCustomer(centrava);
    expect(created.lastResponse).toMatchObject({ status: 201, requestId: "req_1", idempotentReplayed: true });
    expect(JSON.parse(JSON.stringify(created))).toEqual(customer);
    expect(Object.keys(created)).toEqual(["id", "object"]);
  });

  it("accept the caller's own idempotency key, and refuse one that cannot be sent", async () => {
    const { centrava, requests } = fakeApi([json(customer, 201)]);
    await centrava.customers.create({ external_ref: "u" }, { idempotencyKey: "order 42" });
    expect(requests[0]?.headers.get("idempotency-key")).toBe('"order 42"');
    for (const idempotencyKey of ["", 'a"b', "a\\b", "a\nb", "é", "x".repeat(256)]) {
      await expect(centrava.customers.create({ external_ref: "u" }, { idempotencyKey })).rejects.toThrow(TypeError);
    }
    expect(requests).toHaveLength(1);
  });
});
