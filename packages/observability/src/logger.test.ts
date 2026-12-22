import { Writable } from "node:stream";
import { describe, expect, it } from "vitest";
import { createLogger, logDestination, REDACTED } from "./logger.js";

function capture(): { stream: Writable; lines: () => Record<string, unknown>[] } {
  const chunks: string[] = [];
  const stream = new Writable({
    write(chunk, _enc, cb) {
      chunks.push(String(chunk));
      cb();
    },
  });
  return {
    stream,
    lines: () =>
      chunks
        .join("")
        .trim()
        .split("\n")
        .map((l) => JSON.parse(l) as Record<string, unknown>),
  };
}

describe("logDestination", () => {
  it("writes synchronously, so the last lines before an exit are never lost", () => {
    const destination = logDestination() as unknown as { sync: boolean; fd: number };
    expect(destination.sync).toBe(true);
    expect(destination.fd).toBe(1);
  });
});

describe("createLogger redaction", () => {
  it("redacts top-level and nested secrets and HTTP auth headers", () => {
    const out = capture();
    const logger = createLogger({ service: "test" }, out.stream);
    logger.info(
      {
        password: "hunter2",
        apiKey: "ck_test_abc",
        webhook: { signingSecret: "whsec_123", url: "https://example.com/hook" },
        req: {
          headers: { authorization: "Bearer xyz", cookie: "session=abc", "x-api-key": "ck_live_1", accept: "json" },
        },
      },
      "event",
    );
    const [line] = out.lines();
    const serialized = JSON.stringify(line);
    for (const secret of ["hunter2", "ck_test_abc", "whsec_123", "Bearer xyz", "session=abc", "ck_live_1"]) {
      expect(serialized).not.toContain(secret);
    }
    expect(line?.["password"]).toBe(REDACTED);
    expect((line?.["webhook"] as Record<string, unknown> | undefined)?.["url"]).toBe("https://example.com/hook");
  });

  it("adds service, ISO time and a string level to every line", () => {
    const out = capture();
    createLogger({ service: "indexer", base: { version: "0.0.0" } }, out.stream).warn("hello");
    const [line] = out.lines();
    expect(line).toMatchObject({ service: "indexer", version: "0.0.0", level: "warn", msg: "hello" });
    expect(String(line?.["time"])).toMatch(/^\d{4}-\d{2}-\d{2}T/);
  });
});
