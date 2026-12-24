import { describe, expect, it } from "vitest";
import { testWorkerEnv } from "../test-support/env.js";

describe("worker environment", () => {
  it("allows http webhooks for local development", () => {
    expect(testWorkerEnv({ ALLOW_HTTP_WEBHOOKS: "true" }).ALLOW_HTTP_WEBHOOKS).toBe(true);
  });

  it("refuses ALLOW_HTTP_WEBHOOKS in production", () => {
    expect(() => testWorkerEnv({ NODE_ENV: "production", ALLOW_HTTP_WEBHOOKS: "true" })).toThrow(/ALLOW_HTTP_WEBHOOKS/);
    expect(testWorkerEnv({ NODE_ENV: "production" }).ALLOW_HTTP_WEBHOOKS).toBe(false);
  });
});
