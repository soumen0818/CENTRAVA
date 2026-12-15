import { describe, expect, it } from "vitest";
import { err, ok, type Result } from "../result.js";
import { DOMAIN_ERROR_CODES, DomainError, isDomainError } from "./domain-error.js";

describe("DomainError", () => {
  it("carries a stable code, details and cause", () => {
    const cause = new Error("root cause");
    const error = new DomainError("conflict", "already exists", { details: { field: "external_ref" }, cause });
    expect(error).toBeInstanceOf(Error);
    expect(error.name).toBe("DomainError");
    expect(error.code).toBe("conflict");
    expect(error.details).toEqual({ field: "external_ref" });
    expect(error.cause).toBe(cause);
  });

  it("isDomainError narrows by code", () => {
    const error = new DomainError("invalid_id", "bad id");
    expect(isDomainError(error)).toBe(true);
    expect(isDomainError(error, "invalid_id")).toBe(true);
    expect(isDomainError(error, "conflict")).toBe(false);
    expect(isDomainError(new Error("plain"))).toBe(false);
  });

  it("codes are unique snake_case", () => {
    expect(new Set(DOMAIN_ERROR_CODES).size).toBe(DOMAIN_ERROR_CODES.length);
    for (const code of DOMAIN_ERROR_CODES) expect(code).toMatch(/^[a-z]+(_[a-z]+)*$/);
  });
});

describe("Result", () => {
  it("is a discriminated union", () => {
    const parse = (value: string): Result<number, string> => (value === "" ? err("empty") : ok(value.length));
    const good = parse("abc");
    const bad = parse("");
    expect(good.ok && good.value).toBe(3);
    expect(!bad.ok && bad.error).toBe("empty");
  });
});
