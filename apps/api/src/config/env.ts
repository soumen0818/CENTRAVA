// API environment: validated once at startup; the process refuses to start on any problem.
import {
  checkStellarEnv,
  flag,
  httpUrl,
  isUnencrypted,
  loadEnvOrExit,
  logLevel,
  nodeEnv,
  optional,
  port,
  postgresUrl,
  secret,
  stellarEnvShape,
} from "@centrava/core/env";
import { z } from "zod";

/** A positive integer given as a string. */
function positiveInt(defaultValue: number) {
  return z.coerce
    .number({ error: "must be a number" })
    .int({ error: "must be an integer" })
    .min(1, { error: "must be at least 1" })
    .max(1_000_000, { error: "must be at most 1000000" })
    .default(defaultValue);
}

const PROXY_NAMES = new Set(["loopback", "linklocal", "uniquelocal"]);
const IP_OR_CIDR = /^(?:\d{1,3}(?:\.\d{1,3}){3}|[0-9a-f:]*:[0-9a-f:.]*)(?:\/\d{1,3})?$/i;

/**
 * Express "trust proxy": which proxies may tell us the client address (X-Forwarded-For). `false`
 * (default: the TCP peer is the client), a number of proxy hops, or a comma-separated list of
 * addresses, CIDR ranges and the names loopback, linklocal, uniquelocal. Too wide a setting lets
 * clients choose their own address and dodge per-address rate limits.
 */
function trustProxy() {
  return z
    .string()
    .default("false")
    .transform((value, ctx): false | number | string[] => {
      const text = value.trim();
      if (text === "false" || text === "") return false;
      if (/^\d{1,2}$/.test(text)) return Number(text);
      const entries = text.split(",").map((entry) => entry.trim());
      if (entries.every((entry) => PROXY_NAMES.has(entry) || IP_OR_CIDR.test(entry))) return entries;
      ctx.addIssue({
        code: "custom",
        message: "must be false, a hop count, or a list of addresses, CIDR ranges, loopback, linklocal, uniquelocal",
      });
      return z.NEVER;
    });
}

export const apiEnvSchema = z
  .object({
    NODE_ENV: nodeEnv,
    LOG_LEVEL: logLevel,
    API_PORT: port(4000),
    API_METRICS_PORT: port(9464),
    APP_URL: httpUrl(),
    API_URL: httpUrl(),
    DATABASE_URL_APP: postgresUrl(),
    /** Better Auth's role (centrava_auth): identity tables only (migration 0016). */
    DATABASE_URL_AUTH: postgresUrl(),
    BETTER_AUTH_SECRET: secret(32),
    BETTER_AUTH_URL: httpUrl(),
    API_KEY_PEPPER_V1: secret(32),
    /**
     * Pepper rotation: set V2 and new keys are hashed with it, while keys made with V1 keep working.
     * V1 can be dropped only once no active key uses it.
     */
    API_KEY_PEPPER_V2: optional(secret(32)),
    /**
     * Key-encryption key for webhook signing secrets (envelope encryption, security-architecture.md
     * §3). The API seals new secrets with it and the worker opens them, so both need the same value.
     */
    WEBHOOK_SECRET_KEK: secret(32),
    /**
     * Local development only: webhook URLs may use http://, any port and private addresses
     * (testnet endpoints only; refused in production).
     */
    ALLOW_HTTP_WEBHOOKS: flag(false),
    /** Sender of verification and password-reset emails. */
    EMAIL_FROM: z.string().min(3).default("Centrava (testnet) <no-reply@localhost>"),
    /**
     * `smtp://user:pass@host:587` or `smtps://…:465`. Unset: emails are written to the log instead
     * of being sent (development only; refused in production).
     */
    SMTP_URL: optional(z.url({ protocol: /^smtps?$/, error: "must be an smtp:// or smtps:// URL" })),
    /**
     * Refuse passwords known from data breaches (Have I Been Pwned range API; only 5 characters of
     * the password's SHA-1 hash are sent). `off` for offline or air-gapped deployments, and tests.
     */
    PASSWORD_BREACH_CHECK: z.enum(["hibp", "off"]).default("hibp"),
    TRUST_PROXY: trustProxy(),
    /** Per API key and per signed-in member: requests at once, and per second sustained. */
    RATE_LIMIT_BURST: positiveInt(100),
    RATE_LIMIT_PER_SECOND: positiveInt(25),
    /** Per client address, for public routes and failed authentication. */
    RATE_LIMIT_IP_BURST: positiveInt(60),
    RATE_LIMIT_IP_PER_SECOND: positiveInt(10),
    OTEL_EXPORTER_OTLP_ENDPOINT: optional(httpUrl()),
    ...stellarEnvShape,
  })
  .superRefine(checkStellarEnv)
  .superRefine((env, ctx) => {
    if (env.NODE_ENV === "production" && env.SMTP_URL === undefined) {
      ctx.addIssue({
        code: "custom",
        path: ["SMTP_URL"],
        message: "is required in production (without it, emails with sign-in links would only be logged)",
      });
    }
    // Over http the session cookie would travel readable, and Better Auth would not mark it `Secure`.
    for (const name of ["APP_URL", "API_URL", "BETTER_AUTH_URL"] as const) {
      if (env.NODE_ENV === "production" && isUnencrypted(env[name])) {
        ctx.addIssue({ code: "custom", path: [name], message: "must use https:// in production" });
      }
    }
    if (env.NODE_ENV === "production" && env.ALLOW_HTTP_WEBHOOKS) {
      ctx.addIssue({
        code: "custom",
        path: ["ALLOW_HTTP_WEBHOOKS"],
        message: "must be false in production (it lets webhooks reach private addresses)",
      });
    }
  });

export type ApiEnv = z.output<typeof apiEnvSchema>;

/** Injection token for the validated environment. */
export const API_ENV = Symbol("API_ENV");

export function loadApiEnv(source: Readonly<Record<string, string | undefined>> = process.env): ApiEnv {
  return loadEnvOrExit("api", apiEnvSchema, source);
}
