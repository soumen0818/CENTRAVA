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
    BETTER_AUTH_SECRET: secret(32),
    BETTER_AUTH_URL: httpUrl(),
    API_KEY_PEPPER_V1: secret(32),
    ALLOW_HTTP_WEBHOOKS: flag(false),
    OTEL_EXPORTER_OTLP_ENDPOINT: optional(httpUrl()),
    ...stellarEnvShape,
  })
  .superRefine(checkStellarEnv);

export type ApiEnv = z.output<typeof apiEnvSchema>;

/** Injection token for the validated environment. */
export const API_ENV = Symbol("API_ENV");

export function loadApiEnv(source: Readonly<Record<string, string | undefined>> = process.env): ApiEnv {
  return loadEnvOrExit("api", apiEnvSchema, source);
}
