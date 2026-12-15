import { describe, expect, it } from "vitest";
import { startTracing } from "./tracing.js";

describe("startTracing", () => {
  it("is a no-op when no OTLP endpoint is configured", async () => {
    const handle = await startTracing({ serviceName: "api", otlpEndpoint: undefined });
    await expect(handle.shutdown()).resolves.toBeUndefined();
  });
});
