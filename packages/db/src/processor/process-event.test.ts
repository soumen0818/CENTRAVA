import { DomainError } from "@centrava/core";
import { describe, expect, it } from "vitest";
import { isTransient } from "./process-event.js";

const pgError = (code: string) => Object.assign(new Error(`pg ${code}`), { code });
/** Drizzle wraps driver errors and keeps the original as `cause`. */
const wrapped = (cause: unknown) => Object.assign(new Error("Failed query"), { cause });

describe("isTransient", () => {
  it.each([
    ["a lost connection", pgError("08006")],
    ["a serialization failure", pgError("40001")],
    ["a deadlock", pgError("40P01")],
    ["too many connections", pgError("53300")],
    ["an administrator shutdown", pgError("57P01")],
    ["a reset socket", pgError("ECONNRESET")],
    ["a refused connection", pgError("ECONNREFUSED")],
    ["a wrapped serialization failure", wrapped(pgError("40001"))],
    // A domain error's own code ("conflict") is not a database code: look at what caused it.
    ["a domain error caused by a deadlock", new DomainError("conflict", "twice", { cause: pgError("40P01") })],
  ])("treats %s as transient (not the event's fault)", (_name, error) => {
    expect(isTransient(error)).toBe(true);
  });

  it.each([
    ["a unique violation", pgError("23505")],
    ["a check violation", pgError("23514")],
    ["a raised exception", pgError("P0001")],
    ["a wrapped unique violation", wrapped(pgError("23505"))],
    ["an invariant violation", new DomainError("invariant_violation", "bug")],
    ["a domain error wrapping nothing", wrapped(new DomainError("conflict", "twice"))],
    ["a plain error", new Error("boom")],
    ["a thrown string", "boom"],
    ["undefined", undefined],
  ])("counts %s as an attempt against the event", (_name, error) => {
    expect(isTransient(error)).toBe(false);
  });
});
