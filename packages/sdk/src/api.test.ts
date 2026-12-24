import { describe, expect, expectTypeOf, it } from "vitest";
import {
  apiKeyAuth,
  type Balance,
  type Customer,
  createClient,
  createCustomer,
  getAuthContext,
  getCustomer,
  listDeposits,
  type Problem,
} from "./api.js";

const BASE_URL = "https://api.centrava.test";
const KEY = "ck_test_example";

const customer: Customer = {
  id: "cus_01HZY0000000000000000000",
  object: "customer",
  environment: "testnet",
  external_ref: "user-42",
  display_name: null,
  metadata: {},
  status: "active",
  created_at: "2026-12-24T00:00:00.000Z",
  updated_at: "2026-12-24T00:00:00.000Z",
};

/** A client whose fetch records each request and answers with the given response. */
function fakeClient(respond: () => Response) {
  const requests: Request[] = [];
  const client = createClient({
    baseUrl: BASE_URL,
    auth: apiKeyAuth(KEY),
    fetch: async (input, init) => {
      requests.push(new Request(input, init));
      return respond();
    },
  });
  return { client, requests };
}

const json = (status: number, body: unknown, type = "application/json") =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": type } });

describe("@centrava/sdk/api (generated client)", () => {
  it("sends the API key as a bearer token only, never as a cookie", async () => {
    const { client, requests } = fakeClient(() => json(200, {}));
    await getAuthContext({ client });
    const [request] = requests;
    expect(request?.method).toBe("GET");
    expect(request?.url).toBe(`${BASE_URL}/v1/whoami`);
    expect(request?.headers.get("authorization")).toBe(`Bearer ${KEY}`);
    expect(request?.headers.get("cookie")).toBeNull();
  });

  it("fills path parameters (encoded) and returns typed data", async () => {
    const { client, requests } = fakeClient(() => json(200, customer));
    const { data, error } = await getCustomer({ client, path: { id: "cus_a/b" } });
    expect(requests[0]?.url).toBe(`${BASE_URL}/v1/customers/cus_a%2Fb`);
    expect(error).toBeUndefined();
    expect(data).toEqual(customer);
    expectTypeOf(data).toEqualTypeOf<Customer | undefined>();
  });

  it("sends JSON bodies and the idempotency key header", async () => {
    const { client, requests } = fakeClient(() => json(201, customer));
    await createCustomer({
      client,
      body: { external_ref: "user-42" },
      headers: { "Idempotency-Key": '"8e03978e-40d5-43e8-bc93-6894a57f9324"' },
    });
    const request = requests[0];
    expect(request?.method).toBe("POST");
    expect(request?.headers.get("content-type")).toBe("application/json");
    expect(request?.headers.get("idempotency-key")).toBe('"8e03978e-40d5-43e8-bc93-6894a57f9324"');
    expect(await request?.json()).toEqual({ external_ref: "user-42" });
  });

  it("serializes query parameters", async () => {
    const { client, requests } = fakeClient(() => json(200, { object: "list", data: [], has_more: false }));
    await listDeposits({ client, query: { limit: "10" } });
    expect(new URL(requests[0]?.url ?? "").searchParams.get("limit")).toBe("10");
  });

  it("parses RFC 9457 problem documents into a typed error", async () => {
    const problem: Problem = {
      type: "https://docs.centrava.dev/errors/resource_not_found",
      title: "Resource not found",
      status: 404,
      code: "resource_not_found",
      detail: "No customer with this ID.",
      request_id: "req_x",
    };
    const { client } = fakeClient(() => json(404, problem, "application/problem+json"));
    const { data, error, response } = await getCustomer({ client, path: { id: customer.id } });
    expect(response?.status).toBe(404);
    expect(data).toBeUndefined();
    expect(error).toEqual(problem);
    expectTypeOf(error).toEqualTypeOf<Problem | undefined>();
  });

  it("types money as integer strings, never numbers", () => {
    expectTypeOf<Balance["amount"]>().toEqualTypeOf<string>();
  });
});
