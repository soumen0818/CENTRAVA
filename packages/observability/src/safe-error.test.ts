import { Writable } from "node:stream";
import { describe, expect, it } from "vitest";
import { httpLoggerOptions } from "./http-logger.js";
import { createLogger } from "./logger.js";
import { safeError, safeErrorMessage } from "./safe-error.js";

/** Built like Drizzle's `DrizzleQueryError`: the values are in the message, the stack and `params`. */
function queryError(params: unknown[], cause?: Error): Error {
  const query = 'select "id" from "sessions" where "sessions"."token" = $1';
  const error = new Error(`Failed query: ${query}\nparams: ${params}`, { cause });
  return Object.assign(error, { query, params });
}

const TOKEN = "live-session-token-1234567890";

function logged(error: unknown): string {
  const chunks: string[] = [];
  const stream = new Writable({
    write(chunk, _encoding, done) {
      chunks.push(String(chunk));
      done();
    },
  });
  createLogger({ service: "test" }, stream).error({ err: error }, "failed");
  return chunks.join("");
}

describe("errors in the logs", () => {
  it("never carry the values of a failed query, but keep the query and the stack", () => {
    const line = logged(queryError([TOKEN], Object.assign(new Error("connection terminated"), { code: "57P01" })));
    expect(line).not.toContain(TOKEN);
    const { err } = JSON.parse(line) as { err: Record<string, unknown> };
    expect(err["message"]).toContain('from "sessions"');
    expect(err["stack"]).toContain("safe-error.test.ts");
    expect(err["cause"]).toMatchObject({ message: "connection terminated", code: "57P01" });
  });

  it("hide values also when they look like part of a stack or span lines", () => {
    expect(logged(queryError([`x\n    at ${TOKEN}\n${TOKEN}`]))).not.toContain(TOKEN);
  });

  it("hide them when the failed query is itself the cause", () => {
    expect(logged(new Error("could not sign in", { cause: queryError([TOKEN]) }))).not.toContain(TOKEN);
    expect(logged(new AggregateError([queryError([TOKEN])], "several"))).not.toContain(TOKEN);
  });

  it("leave out what PostgreSQL says about the row, and email addresses", () => {
    const duplicate = Object.assign(new Error("duplicate key value violates unique constraint"), {
      code: "23505",
      constraint: "users_email_unique",
      detail: "Key (email)=(ada@example.test) already exists.",
    });
    const line = logged(duplicate);
    expect(line).not.toContain("ada@example.test");
    expect(line).toContain("users_email_unique");
    const refused = Object.assign(new Error("550 <ada@example.test> rejected"), { rejected: ["ada@example.test"] });
    expect(logged(refused)).not.toContain("ada@example.test");
  });

  it("are safe on the request's own line too, where pino-http has already serialized the error", () => {
    const serialize = httpLoggerOptions({ service: "test" }).serializers?.["err"];
    const raw = queryError([TOKEN]);
    const already = Object.defineProperty({ type: "Error", message: raw.message, stack: raw.stack }, "raw", {
      value: raw,
    });
    expect(JSON.stringify(serialize?.(already))).not.toContain(TOKEN);
  });

  it("survive a cause that points back to itself, and things that are not errors", () => {
    const loop = new Error("loop");
    loop.cause = loop;
    expect(() => JSON.stringify(safeError(loop))).not.toThrow();
    expect(safeError("text")).toBe("text");
    expect(safeErrorMessage(queryError([TOKEN]))).not.toContain(TOKEN);
    expect(safeErrorMessage("text")).toBe("text");
  });
});
