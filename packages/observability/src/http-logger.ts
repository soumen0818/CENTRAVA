// Options for pino-http (used directly or through nestjs-pino in the NestJS apps).
import type { Options } from "pino-http";
import { type LoggerConfig, loggerOptions } from "./logger.js";
import { CLIENT_REQUEST_ID_HEADER, clientRequestId, genRequestId } from "./request-id.js";

/** Probe and metrics endpoints are polled constantly; logging them would only add noise. */
const QUIET_PATHS = new Set(["/healthz", "/readyz", "/metrics"]);

export function httpLoggerOptions(config: LoggerConfig): Options {
  return {
    ...loggerOptions(config),
    genReqId: genRequestId,
    // Every log line written while handling a request carries its ID, so one request can be
    // followed across log lines (and, later, across services).
    customProps: (req) => {
      const client = clientRequestId(req.headers[CLIENT_REQUEST_ID_HEADER]);
      return client === undefined ? { requestId: req.id } : { requestId: req.id, clientRequestId: client };
    },
    autoLogging: { ignore: (req) => QUIET_PATHS.has((req.url ?? "").split("?")[0] ?? "") },
    customLogLevel: (_req, res, err) => {
      if (err !== undefined || res.statusCode >= 500) return "error";
      if (res.statusCode >= 400) return "warn";
      return "info";
    },
  };
}
