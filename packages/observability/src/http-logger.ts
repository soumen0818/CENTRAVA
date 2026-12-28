// Options for pino-http (used directly or through nestjs-pino in the NestJS apps).
import type { IncomingMessage } from "node:http";
import type { Options } from "pino-http";
import { type LoggerConfig, loggerOptions, REDACTED } from "./logger.js";
import { isProbe } from "./probes.js";
import { CLIENT_REQUEST_ID_HEADER, clientRequestId, genRequestId } from "./request-id.js";
import { requestTraceId } from "./request-tracing.js";
import { safeError } from "./safe-error.js";

export interface HttpLoggerConfig extends LoggerConfig {
  /**
   * Paths whose remainder is a secret, e.g. `/v1/auth/reset-password/` (the token is in the
   * path): everything after the prefix is logged as [REDACTED].
   */
  secretPathPrefixes?: readonly string[];
  /** Fields the application knows about a request, such as who made it. Read again when it ends. */
  context?: (req: IncomingMessage) => Record<string, unknown>;
}

/**
 * The URL as it may appear in logs. Query values are always redacted (keys are kept): links in
 * emails carry one-time tokens in the query string, and a deny-list of parameter names would miss
 * the next one.
 */
export function loggableUrl(url: string, secretPathPrefixes: readonly string[] = []): string {
  const queryStart = url.indexOf("?");
  let path = queryStart === -1 ? url : url.slice(0, queryStart);
  const prefix = secretPathPrefixes.find((p) => path.startsWith(p) && path.length > p.length);
  if (prefix !== undefined) path = `${prefix}${REDACTED}`;
  if (queryStart === -1) return path;
  const keys = [...new URLSearchParams(url.slice(queryStart + 1)).keys()];
  return keys.length === 0 ? path : `${path}?${keys.map((key) => `${encodeURIComponent(key)}=${REDACTED}`).join("&")}`;
}

interface SerializedResponse {
  headers?: Record<string, unknown>;
  [key: string]: unknown;
}

interface SerializedRequest {
  url?: string;
  query?: unknown;
  params?: unknown;
  [key: string]: unknown;
}

export function httpLoggerOptions(config: HttpLoggerConfig): Options {
  const secretPathPrefixes = config.secretPathPrefixes ?? [];
  return {
    ...loggerOptions(config),
    serializers: {
      err: (error: unknown) => safeError(error),
      // `query` and `params` repeat what is in the URL, unredacted: leave them out.
      req: (req: SerializedRequest) => {
        const { query: _query, params: _params, ...rest } = req;
        return { ...rest, url: loggableUrl(req.url ?? "", secretPathPrefixes) };
      },
      // Redirects can carry the same tokens onwards (e.g. to the dashboard's reset page).
      res: (res: SerializedResponse) => {
        const location = res.headers?.["location"];
        if (typeof location !== "string") return res;
        return { ...res, headers: { ...res.headers, location: loggableUrl(location, secretPathPrefixes) } };
      },
    },
    genReqId: genRequestId,
    // Every log line written while handling a request carries its IDs, so one request can be
    // followed across log lines, and with the trace ID across services.
    customProps: (req) => {
      const client = clientRequestId(req.headers[CLIENT_REQUEST_ID_HEADER]);
      const traceId = requestTraceId(req);
      return {
        requestId: req.id,
        ...(traceId === undefined ? {} : { traceId }),
        ...(client === undefined ? {} : { clientRequestId: client }),
        ...config.context?.(req),
      };
    },
    autoLogging: { ignore: (req) => isProbe(req.url) },
    customLogLevel: (_req, res, err) => {
      if (err !== undefined || res.statusCode >= 500) return "error";
      if (res.statusCode >= 400) return "warn";
      return "info";
    },
  };
}
