// Query parameters and paging.
import { describe, expect, expectTypeOf, it } from "vitest";
import { fakeApi, page, problem } from "../test/fake-api.js";
import type { Deposit, DepositListParams, JournalEntryListParams } from "./index.js";

const queries = (requests: Request[]) => requests.map(({ url }) => [...new URL(url).searchParams]);

describe("query parameters", () => {
  it("become the API's own", async () => {
    const { centrava, requests } = fakeApi([page([])]);
    await centrava.deposits.list({
      limit: 50,
      status: "credited",
      created: { gte: new Date("2026-12-01T00:00:00Z"), lt: "2027-01-01T00:00:00Z" },
      ledger: { gte: 100 },
      expand: ["customer", "evidence"],
    });
    await centrava.exceptions.list({ status: ["open", "investigating"] });
    expect(queries(requests)).toEqual([
      [
        ["limit", "50"],
        ["status", "credited"],
        ["created[gte]", "2026-12-01T00:00:00.000Z"],
        ["created[lt]", "2027-01-01T00:00:00Z"],
        ["ledger[gte]", "100"],
        ["expand[]", "customer"],
        ["expand[]", "evidence"],
      ],
      [
        ["status", "open"],
        ["status", "investigating"],
      ],
    ]);
  });

  it("a filter without a value is refused: it would return everybody's records", async () => {
    const { centrava, requests } = fakeApi([page(["dep_other"])]);
    const missing = undefined as unknown as string;
    const lists = [
      centrava.deposits.list({ customer: missing }),
      centrava.deposits.list({ customer: null as unknown as string }),
      centrava.deposits.list({ created: { gte: missing } }),
      centrava.deposits.list({ created: {} }),
      centrava.deposits.list({ created: { gte: new Date("nonsense") } }),
      centrava.deposits.list({ limit: 1.5 }),
      centrava.exceptions.list({ status: [] }),
      centrava.deposits.list({ expand: [] }),
    ];
    for (const list of lists) await expect(list).rejects.toThrow(TypeError);
    expect(requests).toHaveLength(0);
  });

  it("an ID that would call another endpoint is refused", async () => {
    const { centrava, requests } = fakeApi([page([])]);
    for (const id of ["", ".", "..", "a/b", "a?b", undefined as unknown as string]) {
      await expect(centrava.customers.get(id)).rejects.toThrow(TypeError);
    }
    expect(requests).toHaveLength(0);
  });

  it("are typed from the contract", () => {
    expectTypeOf<DepositListParams["limit"]>().toEqualTypeOf<number | undefined>();
    expectTypeOf<DepositListParams["ledger"]>().toEqualTypeOf<{ gte?: number; lt?: number } | undefined>();
    expectTypeOf<DepositListParams["status"]>().toEqualTypeOf<"credited" | "unmatched" | "failed" | undefined>();
    expectTypeOf<JournalEntryListParams>().not.toHaveProperty("expand");
    expectTypeOf<DepositListParams>().not.toHaveProperty("created[gte]");
  });
});

describe("paging", () => {
  it("a loop reads every page once, with the same filters", async () => {
    const { centrava, requests } = fakeApi([page(["a", "b"], "b"), page(["c"], "c"), page(["d"])]);
    const ids: string[] = [];
    for await (const deposit of centrava.deposits.list({ status: "credited" })) {
      expectTypeOf(deposit).toEqualTypeOf<Deposit>();
      ids.push(deposit.id);
    }
    expect(ids).toEqual(["a", "b", "c", "d"]);
    const status = ["status", "credited"];
    expect(queries(requests)).toEqual([[status], [status, ["starting_after", "b"]], [status, ["starting_after", "c"]]]);
  });

  it("stopping early reads no further page", async () => {
    const { centrava, requests } = fakeApi([page(["a", "b"], "b")]);
    for await (const { id } of centrava.deposits.list()) if (id === "a") break;
    expect(requests).toHaveLength(1);
  });

  it("awaiting gives one page, and the next on request", async () => {
    const { centrava } = fakeApi([page(["a"], "a"), page(["b"])]);
    const first = await centrava.deposits.list();
    expect(first).toMatchObject({ has_more: true, next_cursor: "a" });
    expect(first.lastResponse.requestId).toBe("req_1");
    expect(Object.keys(first)).toEqual(["data", "has_more", "next_cursor"]);
    const second = await first.nextPage();
    expect(second?.data.map(({ id }) => id)).toEqual(["b"]);
    expect(await second?.nextPage()).toBeNull();
  });

  it("an error on a later page ends the loop with that error, never as if complete", async () => {
    const { centrava } = fakeApi([page(["a"], "a"), problem(403, "permission_denied")]);
    const ids: string[] = [];
    await expect(async () => {
      for await (const { id } of centrava.deposits.list()) ids.push(id);
    }).rejects.toMatchObject({ code: "permission_denied" });
    expect(ids).toEqual(["a"]);
  });
});
