import { describe, expect, it } from "vitest";
import { unwrap } from "./api-problem.js";

describe("unwrap", () => {
  it("returns the data", async () => {
    expect(await unwrap(Promise.resolve({ data: { id: "x" } }))).toEqual({ id: "x" });
  });

  it("throws the API's problem document with its code and request ID", async () => {
    const error = { code: "destination_exists", detail: "Already registered.", request_id: "req_1" };
    await expect(
      unwrap(Promise.resolve({ error, response: new Response(null, { status: 409 }) })),
    ).rejects.toMatchObject({
      status: 409,
      code: "destination_exists",
      message: "Already registered.",
      requestId: "req_1",
    });
  });

  it("survives an answer that is not a problem document, or none at all", async () => {
    await expect(
      unwrap(Promise.resolve({ error: "<html>", response: new Response(null, { status: 504 }) })),
    ).rejects.toMatchObject({ status: 504, code: "unknown", message: "The API answered 504" });
    await expect(unwrap(Promise.resolve({}))).rejects.toMatchObject({ status: 502, code: "unknown" });
  });
});
