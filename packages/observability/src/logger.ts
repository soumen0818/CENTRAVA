// Structured JSON logging with mandatory redaction of secrets (docs/security/security-architecture.md).
import { type DestinationStream, type Logger, type LoggerOptions, pino } from "pino";
import { safeError } from "./safe-error.js";

export const REDACTED = "[REDACTED]";

/**
 * Paths whose values must never appear in logs. Pino redaction supports one wildcard level, so
 * sensitive keys are listed at the top level, one level deep, and in HTTP request/response
 * headers.
 */
const SENSITIVE_KEYS = [
  "password",
  "secret",
  "token",
  "accessToken",
  "refreshToken",
  "apiKey",
  "api_key",
  "authorization",
  "cookie",
  "signingSecret",
  "webhookSecret",
  "privateKey",
  "secretKey",
  "seed",
  "mnemonic",
  "pepper",
] as const;

export const REDACT_PATHS: readonly string[] = [
  ...SENSITIVE_KEYS,
  ...SENSITIVE_KEYS.map((k) => `*.${k}`),
  "req.headers.authorization",
  "req.headers.cookie",
  'req.headers["x-api-key"]',
  'req.headers["webhook-signature"]',
  'res.headers["set-cookie"]',
];

export interface LoggerConfig {
  service: string;
  level?: LoggerOptions["level"];
  /** Extra static fields on every line (e.g. version, environment). */
  base?: Record<string, string>;
}

/** Pino options shared by the plain logger and the HTTP logger. */
export function loggerOptions(config: LoggerConfig): LoggerOptions {
  return {
    level: config.level ?? "info",
    base: { service: config.service, ...config.base },
    redact: { paths: [...REDACT_PATHS], censor: REDACTED },
    serializers: { err: (error: unknown) => safeError(error) },
    timestamp: pino.stdTimeFunctions.isoTime,
    formatters: { level: (label) => ({ level: label }) },
  };
}

/**
 * Where log lines go: stdout, written synchronously. pino's default stdout stream is asynchronous
 * (pino 10), so the last lines before an exit (shutdown, a fatal error) can be lost when the process
 * ends before the buffer is flushed (verification log V48). Those are the lines that matter most.
 */
export function logDestination(): DestinationStream {
  return pino.destination({ dest: 1, sync: true });
}

/** Create a logger. Pass `destination` in tests to capture output. */
export function createLogger(config: LoggerConfig, destination: DestinationStream = logDestination()): Logger {
  return pino(loggerOptions(config), destination);
}
