import { createClient } from "@centrava/sdk/api";
import { describe, expect, it } from "vitest";
import { lookupJump, resolveJump } from "./command-jump.js";

const ID = "0".repeat(26);
const W = `W${"A".repeat(68)}`;
const G = `G${"A".repeat(55)}`;
const C = `C${"B".repeat(55)}`;

describe("resolveJump", () => {
  it("opens a public ID's page directly", () => {
    expect(resolveJump(`dep_${ID}`, "acme", "testnet")).toEqual({
      kind: "page",
      label: `Open deposit dep_${ID}`,
      href: `/acme/testnet/deposits/dep_${ID}`,
    });
    expect(resolveJump(`  evt_${ID} `, "acme", "testnet")).toMatchObject({
      href: `/acme/testnet/developers/events/evt_${ID}`,
    });
    expect(resolveJump(`addr_${ID}`, "acme", "testnet")).toMatchObject({
      href: `/acme/testnet/deposits?deposit_address=addr_${ID}`,
    });
  });

  it("filters deposits by a transaction hash (lowercased)", () => {
    const hash = "AB".repeat(32);
    expect(resolveJump(hash, "acme", "testnet")).toMatchObject({
      kind: "page",
      href: `/acme/testnet/deposits?transaction_hash=${"ab".repeat(32)}`,
    });
  });

  it("looks addresses up in the API", () => {
    expect(resolveJump(W, "acme", "testnet")).toMatchObject({ kind: "lookup", target: "deposit-address", value: W });
    expect(resolveJump(G, "acme", "testnet")).toMatchObject({ kind: "lookup", target: "destination" });
    expect(resolveJump(C, "acme", "testnet")).toMatchObject({ kind: "lookup", target: "destination" });
  });

  it("ignores everything else, including IDs without a page", () => {
    for (const text of ["", "deposits", `key_${ID}`, `usr_${ID}`, "w".repeat(69), "ab".repeat(31)]) {
      expect(resolveJump(text, "acme", "testnet"), text).toBeNull();
    }
  });
});

function fakeApi(routes: Record<string, unknown>) {
  const seen: string[] = [];
  const client = createClient({
    baseUrl: "http://dash.test/api",
    fetch: async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(new Request(input, init).url);
      seen.push(`${url.pathname}${url.search}`);
      const body = routes[url.pathname] ?? { object: "list", data: [], has_more: false };
      return new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });
    },
  });
  return { client, seen };
}

const list = (data: unknown[]) => ({ object: "list", data, has_more: false });

describe("lookupJump", () => {
  it("opens the customer that owns a W… deposit address", async () => {
    const { client, seen } = fakeApi({
      "/api/v1/deposit-addresses": list([{ id: `addr_${ID}`, customer: `cus_${ID}`, destination: `dst_${ID}` }]),
    });
    const jump = resolveJump(W, "acme", "testnet");
    if (jump?.kind !== "lookup") throw new Error("expected a look-up");
    expect(await lookupJump(jump, client, "acme", "testnet")).toBe(`/acme/testnet/customers/cus_${ID}`);
    expect(seen).toEqual([`/api/v1/deposit-addresses?address=${W}&limit=2`]);
  });

  it("opens a destination by its address", async () => {
    const { client } = fakeApi({ "/api/v1/destinations": list([{ id: `dst_${ID}`, address: C }]) });
    const jump = resolveJump(C, "acme", "testnet");
    if (jump?.kind !== "lookup") throw new Error("expected a look-up");
    expect(await lookupJump(jump, client, "acme", "testnet")).toBe(`/acme/testnet/developers/destinations/dst_${ID}`);
  });

  it("falls back from destinations to deposit addresses for a G… account, and to null", async () => {
    const shared = fakeApi({
      "/api/v1/deposit-addresses": list([
        { id: `addr_${ID}`, customer: `cus_${ID}`, destination: `dst_${ID}` },
        { id: `addr_${"1".repeat(26)}`, customer: `cus_${"1".repeat(26)}`, destination: `dst_${ID}` },
      ]),
    });
    const jump = resolveJump(G, "acme", "testnet");
    if (jump?.kind !== "lookup") throw new Error("expected a look-up");
    expect(await lookupJump(jump, shared.client, "acme", "testnet")).toBe(
      `/acme/testnet/developers/destinations/dst_${ID}`,
    );
    expect(await lookupJump(jump, fakeApi({}).client, "acme", "testnet")).toBeNull();

    const contract = resolveJump(C, "acme", "testnet");
    if (contract?.kind !== "lookup") throw new Error("expected a look-up");
    const empty = fakeApi({});
    expect(await lookupJump(contract, empty.client, "acme", "testnet")).toBeNull();
    expect(empty.seen).toHaveLength(1); // a C… address is never a deposit address
  });

  it("reads every page of destinations", async () => {
    const seen: string[] = [];
    const client = createClient({
      baseUrl: "http://dash.test/api",
      fetch: async (input: RequestInfo | URL, init?: RequestInit) => {
        const after = new URL(new Request(input, init).url).searchParams.get("starting_after");
        seen.push(after ?? "first");
        const body = after
          ? list([{ id: `dst_${ID}`, address: C }])
          : { ...list([{ id: "dst_other", address: "C-other" }]), has_more: true };
        return Response.json(body);
      },
    });
    const jump = resolveJump(C, "acme", "testnet");
    if (jump?.kind !== "lookup") throw new Error("expected a look-up");
    expect(await lookupJump(jump, client, "acme", "testnet")).toBe(`/acme/testnet/developers/destinations/dst_${ID}`);
    expect(seen).toEqual(["first", "dst_other"]);
  });

  it("fails loudly when the API fails, instead of saying nothing matches", async () => {
    const failing = (status: number) =>
      createClient({ baseUrl: "http://dash.test/api", fetch: async () => Response.json({ code: "x" }, { status }) });
    const jump = resolveJump(W, "acme", "testnet");
    if (jump?.kind !== "lookup") throw new Error("expected a look-up");
    await expect(lookupJump(jump, failing(502), "acme", "testnet")).rejects.toThrow(/502/);
    expect(await lookupJump(jump, failing(403), "acme", "testnet")).toBeNull();
  });
});
