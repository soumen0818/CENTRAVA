// API environment: validated once at startup; the process refuses to start on any problem.
import {
  checkStellarEnv,
  flag,
  httpUrl,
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
  });

export type ApiEnv = z.output<typeof apiEnvSchema>;

/** Injection token for the validated environment. */
export const API_ENV = Symbol("API_ENV");

export function loadApiEnv(source: Readonly<Record<string, string | undefined>> = process.env): ApiEnv {
  return loadEnvOrExit("api", apiEnvSchema, source);
}
