import { describe, expect, it } from "vitest";
import { testApiEnv } from "../test-support/env.js";
import { apiEnvSchema } from "./env.js";

describe("email settings", () => {
  it("treat an empty SMTP_URL as not set (emails go to the log)", () => {
    expect(testApiEnv({ SMTP_URL: "" }).SMTP_URL).toBeUndefined();
  });

  it("accept only smtp:// and smtps:// URLs", () => {
    expect(testApiEnv({ SMTP_URL: "smtps://user:pass@smtp.example.com:465" }).SMTP_URL).toBe(
      "smtps://user:pass@smtp.example.com:465",
    );
    expect(() => testApiEnv({ SMTP_URL: "https://smtp.example.com" })).toThrow(/smtp:\/\/ or smtps:\/\//);
  });

  it("require SMTP_URL in production", () => {
    expect(() => testApiEnv({ NODE_ENV: "production" })).toThrow(/SMTP_URL/);
    expect(testApiEnv({ NODE_ENV: "production", SMTP_URL: "smtp://mail.internal:587" }).NODE_ENV).toBe("production");
  });
});

describe("unencrypted addresses", () => {
  const production = { NODE_ENV: "production", SMTP_URL: "smtp://mail.internal:587" };

  it.each(["APP_URL", "API_URL", "BETTER_AUTH_URL", "STELLAR_RPC_URLS"])("%s must be https in production", (name) => {
    expect(() => testApiEnv({ ...production, [name]: "http://centrava.example" })).toThrow(new RegExp(name));
    expect(() => testApiEnv({ ...production, [name]: "http://localhost.evil.example" })).toThrow(new RegExp(name));
    expect(testApiEnv({ ...production, [name]: "https://centrava.example" }).NODE_ENV).toBe("production");
    expect(testApiEnv({ [name]: "http://centrava.example" }).NODE_ENV).toBe("test");
  });
});

describe("webhooks", () => {
  it("require the key-encryption key for webhook secrets", () => {
    expect(() => testApiEnv({ WEBHOOK_SECRET_KEK: "" })).toThrow(/WEBHOOK_SECRET_KEK/);
    expect(() => testApiEnv({ WEBHOOK_SECRET_KEK: "too-short" })).toThrow(/WEBHOOK_SECRET_KEK/);
  });

  it("refuse ALLOW_HTTP_WEBHOOKS in production", () => {
    const production = { NODE_ENV: "production", SMTP_URL: "smtp://mail.internal:587" };
    expect(() => testApiEnv({ ...production, ALLOW_HTTP_WEBHOOKS: "true" })).toThrow(/ALLOW_HTTP_WEBHOOKS/);
    expect(testApiEnv({ ALLOW_HTTP_WEBHOOKS: "true" }).ALLOW_HTTP_WEBHOOKS).toBe(true);
  });
});

describe("TRUST_PROXY", () => {
  it("defaults to trusting no proxy", () => {
    expect(testApiEnv().TRUST_PROXY).toBe(false);
    expect(testApiEnv({ TRUST_PROXY: "false" }).TRUST_PROXY).toBe(false);
  });

  it("accepts a hop count or a list of addresses, ranges and Express names", () => {
    expect(testApiEnv({ TRUST_PROXY: "1" }).TRUST_PROXY).toBe(1);
    expect(testApiEnv({ TRUST_PROXY: "loopback, 10.0.0.0/8, fd00::/8" }).TRUST_PROXY).toEqual([
      "loopback",
      "10.0.0.0/8",
      "fd00::/8",
    ]);
  });

  it("refuses anything else", () => {
    for (const value of ["true", "everyone", "10.0.0.0/8, *"]) {
      expect(() => testApiEnv({ TRUST_PROXY: value }), value).toThrow(/TRUST_PROXY/);
    }
  });
});

describe("rate limits", () => {
  it("default to the documented budgets", () => {
    const shape = apiEnvSchema.shape;
    expect(shape.RATE_LIMIT_BURST.parse(undefined)).toBe(100);
    expect(shape.RATE_LIMIT_PER_SECOND.parse(undefined)).toBe(25);
    expect(shape.RATE_LIMIT_IP_BURST.parse(undefined)).toBe(60);
    expect(shape.RATE_LIMIT_IP_PER_SECOND.parse(undefined)).toBe(10);
  });

  it("accept only positive integers", () => {
    expect(testApiEnv({ RATE_LIMIT_BURST: "250" }).RATE_LIMIT_BURST).toBe(250);
    for (const value of ["0", "-1", "2.5", "many"]) {
      expect(() => testApiEnv({ RATE_LIMIT_BURST: value }), value).toThrow(/RATE_LIMIT_BURST/);
    }
  });
});
