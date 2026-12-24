import { describe, expect, it } from "vitest";
import type { SafeFetchResult } from "../http/safe-fetch.js";
import {
  decideOutcome,
  excerpt,
  MAX_ATTEMPTS,
  MAX_EXCERPT_BYTES,
  RETRY_SCHEDULE_MS,
  retryDelayMs,
} from "./delivery-policy.js";

const now = new Date("2026-12-24T10:00:00.000Z");
const response = (status: number, body = ""): SafeFetchResult => ({
  kind: "response",
  status,
  headers: {},
  body,
  truncated: false,
  address: "203.0.113.10",
  durationMs: 12,
});

describe("the retry schedule", () => {
  it("is 5 s, 5 min, 30 min, 2 h, 5 h, 10 h, 10 h: 8 attempts over about 27½ hours", () => {
    expect(RETRY_SCHEDULE_MS.map((ms) => ms / 1000)).toEqual([5, 300, 1800, 7200, 18000, 36000, 36000]);
    expect(MAX_ATTEMPTS).toBe(8);
    expect(RETRY_SCHEDULE_MS.reduce((a, b) => a + b, 0) / 3_600_000).toBeCloseTo(27.58, 2);
  });

  it("adds ±20 % jitter, exact in the middle", () => {
    expect(retryDelayMs(1, 0.5)).toBe(5_000);
    expect(retryDelayMs(1, 0)).toBe(4_000);
    expect(retryDelayMs(1, 0.999_999)).toBe(6_000);
    expect(retryDelayMs(7, 0)).toBe(28_800_000);
  });

  it("ends after the eighth attempt", () => {
    expect(retryDelayMs(8, 0.5)).toBeUndefined();
    expect(() => retryDelayMs(0, 0.5)).toThrow(RangeError);
  });
});

describe("decideOutcome", () => {
  it("counts any 2xx as delivered", () => {
    for (const status of [200, 201, 204, 299]) {
      expect(decideOutcome(response(status, "ok"), 1, now, 0.5)).toMatchObject({
        status: "succeeded",
        nextAttemptAt: null,
        responseStatus: status,
        endpointGone: false,
      });
    }
  });

  it("retries 408, 429 and 5xx on the schedule", () => {
    for (const status of [408, 429, 500, 502, 503, 599]) {
      expect(decideOutcome(response(status), 2, now, 0.5)).toEqual({
        status: "failed_retrying",
        nextAttemptAt: new Date(now.getTime() + 300_000),
        responseStatus: status,
        responseBodyExcerpt: null,
        errorCode: null,
        endpointGone: false,
      });
    }
  });

  it("fails other 4xx and 3xx at once, without retries", () => {
    for (const status of [301, 302, 400, 401, 403, 404, 422]) {
      expect(decideOutcome(response(status, "nope"), 1, now, 0.5)).toMatchObject({
        status: "failed",
        nextAttemptAt: null,
        responseBodyExcerpt: "nope",
        endpointGone: false,
      });
    }
  });

  it("disables the endpoint on 410 Gone", () => {
    expect(decideOutcome(response(410), 3, now, 0.5)).toMatchObject({ status: "failed", endpointGone: true });
  });

  it("retries timeouts, network and TLS errors with their reason as the code", () => {
    for (const reason of ["timeout", "connection", "tls"] as const) {
      expect(decideOutcome({ kind: "failed", reason, message: "x", durationMs: 1 }, 1, now, 0.5)).toMatchObject({
        status: "failed_retrying",
        errorCode: reason,
        responseStatus: null,
      });
    }
  });

  it("retries a refused target, naming why", () => {
    const refused = (problem: "dns_failure" | "timeout" | "address_not_allowed") =>
      decideOutcome({ kind: "refused", problem, durationMs: 1 }, 1, now, 0.5).errorCode;
    expect(refused("dns_failure")).toBe("dns");
    expect(refused("timeout")).toBe("timeout");
    expect(refused("address_not_allowed")).toBe("ssrf_blocked");
  });

  it("retries when the delivery could not be signed", () => {
    expect(decideOutcome({ kind: "unsigned", errorCode: "secret_unavailable" }, 1, now, 0.5)).toMatchObject({
      status: "failed_retrying",
      errorCode: "secret_unavailable",
    });
  });

  it("dead-letters a retryable failure on the last attempt", () => {
    expect(decideOutcome(response(503), MAX_ATTEMPTS, now, 0.5)).toMatchObject({ status: "dead", nextAttemptAt: null });
    // A non-retryable answer on the last attempt is still just `failed`.
    expect(decideOutcome(response(400), MAX_ATTEMPTS, now, 0.5).status).toBe("failed");
  });
});

describe("excerpt", () => {
  it("keeps short bodies, drops empty ones and NUL characters", () => {
    expect(excerpt("hello")).toBe("hello");
    expect(excerpt("")).toBeNull();
    expect(excerpt("a\u0000b")).toBe("ab");
    expect(excerpt("\u0000")).toBeNull();
  });

  it("cuts long bodies to 2048 bytes on a character boundary", () => {
    expect(Buffer.byteLength(excerpt("x".repeat(5000)) ?? "")).toBe(MAX_EXCERPT_BYTES);
    // 3-byte characters: 2048 is not a multiple of 3, so the cut steps back to 2046.
    const cut = excerpt("€".repeat(1000)) ?? "";
    expect(Buffer.byteLength(cut)).toBe(2046);
    expect(cut).toBe("€".repeat(682));
  });
});

describe("decideOutcome for a manual retry", () => {
  it("is a single attempt: a retryable failure ends it failed, whatever the attempt number", () => {
    for (const attempt of [2, 5, 9, 20]) {
      expect(decideOutcome(response(503), attempt, now, 0.5, true)).toMatchObject({
        status: "failed",
        nextAttemptAt: null,
        responseStatus: 503,
      });
    }
    expect(
      decideOutcome({ kind: "failed", reason: "timeout", message: "x", durationMs: 1 }, 3, now, 0.5, true),
    ).toMatchObject({ status: "failed", errorCode: "timeout" });
  });

  it("still succeeds on 2xx and still disables the endpoint on 410", () => {
    expect(decideOutcome(response(200), 9, now, 0.5, true).status).toBe("succeeded");
    expect(decideOutcome(response(410), 9, now, 0.5, true)).toMatchObject({ status: "failed", endpointGone: true });
  });
});
