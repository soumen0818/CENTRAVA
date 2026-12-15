// indexer environment: validated once at startup; the process refuses to start on any problem.
import {
  checkStellarEnv,
  httpUrl,
  loadEnvOrExit,
  logLevel,
  nodeEnv,
  optional,
  port,
  postgresUrl,
  stellarEnvShape,
} from "@centrava/core/env";
import { z } from "zod";

export const indexerEnvSchema = z
  .object({
    NODE_ENV: nodeEnv,
    LOG_LEVEL: logLevel,
    INDEXER_PORT: port(4100),
    DATABASE_URL_SYSTEM: postgresUrl(),
    OTEL_EXPORTER_OTLP_ENDPOINT: optional(httpUrl()),
    ...stellarEnvShape,
  })
  .superRefine(checkStellarEnv);

export type IndexerEnv = z.output<typeof indexerEnvSchema>;

/** Injection token for the validated environment. */
export const INDEXER_ENV = Symbol("INDEXER_ENV");

export function loadIndexerEnv(source: Readonly<Record<string, string | undefined>> = process.env): IndexerEnv {
  return loadEnvOrExit("indexer", indexerEnvSchema, source);
}
