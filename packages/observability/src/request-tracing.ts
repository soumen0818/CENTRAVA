// One trace ID per API request (docs/operations/observability-and-runbooks.md §1). It is the one in the
// caller's `traceparent` header (W3C Trace Context), so their logs and ours can be put side by side, or a new
// one. It goes on every log line of the request and back to the caller. With an OTLP endpoint
// configured (tracing.ts), the request is also exported as a span.
import { randomBytes } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import {
  context,
  defaultTextMapGetter,
  isSpanContextValid,
  ROOT_CONTEXT,
  type SpanContext,
  SpanKind,
  SpanStatusCode,
  trace,
} from "@opentelemetry/api";
import { W3CTraceContextPropagator } from "@opentelemetry/core";
import { isProbe } from "./probes.js";

const propagator = new W3CTraceContextPropagator();
const traceIds = new WeakMap<IncomingMessage, string>();

export interface RequestTracingConfig {
  /**
   * The route's template, such as `/v1/deposits/:id`, known once the request was handled. Never the
   * address itself: it can hold a one-time token.
   */
  route: (req: IncomingMessage) => string | undefined;
}

/** The trace ID of a request that passed `requestTracing`. */
export function requestTraceId(req: IncomingMessage): string | undefined {
  return traceIds.get(req);
}

/** Middleware; must come before the request logger. */
export function requestTracing(config: RequestTracingConfig) {
  return (req: IncomingMessage, res: ServerResponse, next: () => void): void => {
    if (isProbe(req.url)) {
      next();
      return;
    }
    const method = req.method ?? "GET";
    const parent = propagator.extract(ROOT_CONTEXT, req.headers, defaultTextMapGetter);
    const span = trace
      .getTracer("@centrava/observability")
      .startSpan(method, { kind: SpanKind.SERVER, attributes: { "http.request.method": method } }, parent);
    const ids = isSpanContextValid(span.spanContext()) ? span.spanContext() : newIds();
    traceIds.set(req, ids.traceId);
    res.setHeader("traceparent", `00-${ids.traceId}-${ids.spanId}-0${ids.traceFlags & 1}`);
    // `close` comes after `finish`, and also when the client goes away before the answer.
    res.once("close", () => {
      const route = config.route(req);
      if (route !== undefined) {
        span.updateName(`${method} ${route}`);
        span.setAttribute("http.route", route);
      }
      if (res.writableFinished) span.setAttribute("http.response.status_code", res.statusCode);
      if (res.statusCode >= 500 || !res.writableFinished) span.setStatus({ code: SpanStatusCode.ERROR });
      span.end();
    });
    context.with(trace.setSpan(parent, span), next);
  };
}

/** Without tracing nobody made IDs, but the log lines still need one. */
function newIds(): SpanContext {
  return { traceId: randomBytes(16).toString("hex"), spanId: randomBytes(8).toString("hex"), traceFlags: 0 };
}
