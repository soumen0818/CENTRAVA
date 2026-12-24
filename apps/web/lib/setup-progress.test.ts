import type { Destination } from "@centrava/sdk/api";
import { describe, expect, it } from "vitest";
import { createDashboardClient } from "./api-client.js";
import { currentStep, loadSetup, vaultAddressProblem } from "./setup-progress.js";

/** A client whose API answers from `routes` (path → body). */
function clientFor(routes: Record<string, unknown>) {
  return createDashboardClient("testnet", {
    origin: "http://localhost:3000",
    fetch: async (input, init) => {
      const { pathname } = new URL(new Request(input, init).url);
      const body = routes[pathname.replace("/api/v1", "")];
      return Response.json(body ?? { code: "not_found", detail: `No ${pathname}` }, { status: body ? 200 : 404 });
    },
  });
}

const list = (...data: unknown[]) => ({ object: "list", data, has_more: false, next_cursor: null });
const vault = (id: string, status: string, assets: number) =>
  ({ id, status, allowed_assets: Array.from({ length: assets }, () => ({ symbol: "XLM" })) }) as unknown as Destination;

describe("setup progress", () => {
  it("starts at the vault", async () => {
    const setup = await loadSetup(clientFor({ "/destinations": list(), "/customers": list() }));
    expect(setup).toEqual({ destination: null, customer: null, address: null });
    expect(currentStep(setup)).toBe("destination");
  });

  it("skips disabled vaults and prefers one that accepts an asset", async () => {
    const setup = await loadSetup(
      clientFor({
        "/destinations": list(
          vault("disabled", "disabled", 1),
          vault("empty", "active", 0),
          vault("ready", "active", 1),
        ),
        "/deposit-addresses": list({ id: "old", status: "disabled", customer: "c" }),
        "/customers": list({ id: "gone", status: "archived" }, { id: "c", status: "active" }),
      }),
    );
    expect(setup.destination?.id).toBe("ready");
    expect(setup.address).toBeNull();
    expect(setup.customer?.id).toBe("c");
    expect(currentStep(setup)).toBe("customer");
  });

  it("is not past the vault while the vault accepts no asset: its deposits would be ignored", () => {
    expect(currentStep({ destination: vault("empty", "active", 0), customer: null, address: null })).toBe(
      "destination",
    );
  });

  it("waits for a deposit once a customer has an active address", async () => {
    const setup = await loadSetup(
      clientFor({
        "/destinations": list(vault("ready", "active", 1)),
        "/deposit-addresses": list({ id: "a", status: "active", customer: "c" }),
        "/customers/c": { id: "c" },
      }),
    );
    expect(setup.customer?.id).toBe("c");
    expect(currentStep(setup)).toBe("deposit");
  });

  it("fails loudly instead of showing an empty setup when the API does", async () => {
    await expect(loadSetup(clientFor({}))).rejects.toMatchObject({ status: 404 });
  });

  it.each([
    [`C${"A".repeat(55)}`, null],
    [`W${"A".repeat(68)}`, /deposit address/],
    [`G${"A".repeat(55)}`, /account address/],
    [`S${"A".repeat(55)}`, /secret key/],
    ["hello", /starts with C/],
  ])("checks the vault address %s", (value, expected) => {
    if (expected === null) expect(vaultAddressProblem(value)).toBeNull();
    else expect(vaultAddressProblem(value)).toMatch(expected);
  });
});
