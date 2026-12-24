import { getCustomer } from "@centrava/sdk/api";
import { describe, expect, it } from "vitest";
import { API_PROXY_PATH, createDashboardClient } from "./api-client.js";

describe("dashboard API client", () => {
  it("calls the API through the same-origin proxy with the environment header and no credentials of its own", async () => {
    const requests: Request[] = [];
    const client = createDashboardClient("testnet", {
      // Outside a browser a relative URL has nothing to resolve against, so name the origin.
      origin: "http://localhost:3000",
      fetch: async (input, init) => {
        requests.push(new Request(input, init));
        return new Response("{}", { status: 200, headers: { "content-type": "application/json" } });
      },
    });
    await getCustomer({ client, path: { id: "cus_01HZY0000000000000000000" } });
    const [request] = requests;
    expect(request?.url).toBe(`http://localhost:3000${API_PROXY_PATH}/v1/customers/cus_01HZY0000000000000000000`);
    expect(request?.headers.get("centrava-environment")).toBe("testnet");
    expect(request?.headers.get("authorization")).toBeNull();
    expect(request?.headers.get("cookie")).toBeNull();
    expect(request?.credentials).toBe("same-origin");
  });

  it("names the page's organization on every request when given one", async () => {
    const requests: Request[] = [];
    const client = createDashboardClient("mainnet", {
      organization: "org_01HZY0000000000000000000",
      origin: "http://localhost:3000",
      fetch: async (input, init) => {
        requests.push(new Request(input, init));
        return new Response("{}", { status: 200, headers: { "content-type": "application/json" } });
      },
    });
    await getCustomer({ client, path: { id: "cus_01HZY0000000000000000000" } });
    expect(requests[0]?.headers.get("centrava-organization")).toBe("org_01HZY0000000000000000000");
    expect(requests[0]?.headers.get("centrava-environment")).toBe("mainnet");
  });
});
