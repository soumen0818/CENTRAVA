// worker environment: validated once at startup; the process refuses to start on any problem.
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

export const workerEnvSchema = z
  .object({
    NODE_ENV: nodeEnv,
    LOG_LEVEL: logLevel,
    WORKER_PORT: port(4200),
    DATABASE_URL_SYSTEM: postgresUrl(),
    WEBHOOK_SECRET_KEK: secret(32),
    /**
     * Lets testnet webhooks use http:// and reach private addresses, for local development
     * (refused in production). The API has the same switch; set both.
     */
    ALLOW_HTTP_WEBHOOKS: flag(false),
    OTEL_EXPORTER_OTLP_ENDPOINT: optional(httpUrl()),
    ...stellarEnvShape,
  })
  .superRefine(checkStellarEnv)
  .superRefine((env, ctx) => {
    if (env.NODE_ENV === "production" && env.ALLOW_HTTP_WEBHOOKS) {
      ctx.addIssue({
        code: "custom",
        path: ["ALLOW_HTTP_WEBHOOKS"],
        message: "must be false in production (it lets webhooks reach private addresses)",
      });
    }
  });

export type WorkerEnv = z.output<typeof workerEnvSchema>;

/** Injection token for the validated environment. */
export const WORKER_ENV = Symbol("WORKER_ENV");

export function loadWorkerEnv(source: Readonly<Record<string, string | undefined>> = process.env): WorkerEnv {
  return loadEnvOrExit("worker", workerEnvSchema, source);
}
