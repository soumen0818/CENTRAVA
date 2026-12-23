import { describe, expect, it } from "vitest";
import { testApiEnv } from "../test-support/env.js";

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
