import { describe, expect, it, vi } from "vitest";
import { z } from "zod";
import {
  checkStellarEnv,
  EnvValidationError,
  flag,
  isPlaceholder,
  loadEnvOrExit,
  parseEnv,
  port,
  postgresUrl,
  STELLAR_PASSPHRASES,
  secret,
  stellarEnvShape,
} from "./index.js";

// A schema shaped like a real service's (apps compose the same building blocks).
const schema = z
  .object({
    PORT: port(4000),
    DATABASE_URL_APP: postgresUrl(),
    BETTER_AUTH_SECRET: secret(32),
    ALLOW_HTTP_WEBHOOKS: flag(false),
    ...stellarEnvShape,
  })
  .superRefine(checkStellarEnv);

const valid = {
  DATABASE_URL_APP: "postgresql://centrava_app:local-dev-password@localhost:5432/centrava",
  BETTER_AUTH_SECRET: "a".repeat(48),
  STELLAR_NETWORK: "testnet",
  STELLAR_RPC_URLS: "https://soroban-testnet.stellar.org, https://backup.example.com/rpc",
  STELLAR_NETWORK_PASSPHRASE: STELLAR_PASSPHRASES.testnet,
};

function problemsOf(source: Record<string, string | undefined>): string[] {
  try {
    parseEnv("test-service", schema, source);
    return [];
  } catch (error) {
    if (!(error instanceof EnvValidationError)) throw error;
    return error.problems.map((p) => `${p.variable}: ${p.message}`);
  }
}

describe("parseEnv", () => {
  it("parses a valid environment and applies defaults and transforms", () => {
    const env = parseEnv("test-service", schema, valid);
    expect(env.PORT).toBe(4000);
    expect(env.ALLOW_HTTP_WEBHOOKS).toBe(false);
    expect(env.FEATURE_MAINNET).toBe(false);
    expect(env.STELLAR_RPC_URLS).toEqual(["https://soroban-testnet.stellar.org", "https://backup.example.com/rpc"]);
  });

  it("reports every missing variable by name", () => {
    const problems = problemsOf({});
    for (const name of [
      "DATABASE_URL_APP",
      "BETTER_AUTH_SECRET",
      "STELLAR_NETWORK",
      "STELLAR_RPC_URLS",
      "STELLAR_NETWORK_PASSPHRASE",
    ]) {
      expect(problems.some((p) => p.startsWith(`${name}:`))).toBe(true);
    }
  });

  it("rejects placeholder secrets from .env.example", () => {
    const problems = problemsOf({ ...valid, BETTER_AUTH_SECRET: "replace-with-random-32-byte-hex-secret-value-here" });
    expect(problems).toEqual(["BETTER_AUTH_SECRET: is still a placeholder; run `pnpm env:init` or set a real value"]);
  });

  it("rejects short secrets", () => {
    expect(problemsOf({ ...valid, BETTER_AUTH_SECRET: "short" })).toEqual([
      "BETTER_AUTH_SECRET: must be at least 32 characters",
    ]);
  });

  it("never includes secret values in the error message", () => {
    const leaked = "replace-me-but-this-should-never-be-printed-anywhere";
    try {
      parseEnv("test-service", schema, { ...valid, BETTER_AUTH_SECRET: leaked });
      expect.unreachable();
    } catch (error) {
      expect(String(error)).not.toContain(leaked);
    }
  });

  it("accepts only the literal strings true/false for flags", () => {
    expect(problemsOf({ ...valid, ALLOW_HTTP_WEBHOOKS: "yes" })).toEqual([
      'ALLOW_HTTP_WEBHOOKS: must be "true" or "false"',
    ]);
  });

  it("rejects a passphrase that does not match the network", () => {
    expect(problemsOf({ ...valid, STELLAR_NETWORK_PASSPHRASE: STELLAR_PASSPHRASES.mainnet })).toEqual([
      "STELLAR_NETWORK_PASSPHRASE: does not match the official passphrase for STELLAR_NETWORK=testnet",
    ]);
  });

  it("keeps mainnet disabled unless FEATURE_MAINNET=true", () => {
    const mainnet = { ...valid, STELLAR_NETWORK: "mainnet", STELLAR_NETWORK_PASSPHRASE: STELLAR_PASSPHRASES.mainnet };
    expect(problemsOf(mainnet)).toEqual([
      "STELLAR_NETWORK: mainnet is disabled; it requires FEATURE_MAINNET=true and the mainnet readiness gate",
    ]);
    expect(problemsOf({ ...mainnet, FEATURE_MAINNET: "true" })).toEqual([]);
  });
});

describe("loadEnvOrExit", () => {
  it("prints a clear report and exits with code 1 on invalid configuration", () => {
    const exit = vi.fn((code: number): never => {
      throw new Error(`exit ${code}`);
    });
    const writeError = vi.fn();
    expect(() => loadEnvOrExit("api", schema, {}, { exit, writeError })).toThrow("exit 1");
    expect(exit).toHaveBeenCalledWith(1);
    const message = String(writeError.mock.calls[0]?.[0]);
    expect(message).toContain("api: invalid environment configuration");
    expect(message).toContain("BETTER_AUTH_SECRET");
    expect(message).toContain("pnpm env:init");
  });
});

describe("isPlaceholder", () => {
  // biome-ignore lint/suspicious/noTemplateCurlyInString: a literal "${SECRET}" is one of the placeholders under test
  it.each(["replace-with-x", "replace-me", "changeme", "CHANGE_ME", "<your-key>", "${SECRET}", "xxxx", "todo"])(
    "detects %s",
    (v) => {
      expect(isPlaceholder(v)).toBe(true);
    },
  );
  it("accepts a random value", () => {
    expect(isPlaceholder("9f2c4e1b7a3d5f60")).toBe(false);
  });
});
