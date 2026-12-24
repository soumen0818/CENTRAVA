// Sends one webhook HTTP request to a customer-supplied URL without letting it reach anything
// internal (webhooks.md §5–6, P6-T03):
//
// 1. The URL is checked and its name resolved by us (`checkWebhookTarget`): https only, allowed
//    ports, and every resolved address public. This runs on every attempt (answers change).
// 2. The connection goes to the address we checked, never to a fresh DNS answer (the socket's
//    lookup is pinned), which defeats DNS rebinding. TLS still verifies the certificate for the
//    URL's hostname (SNI and hostname check use the name, not the IP).
// 3. Redirects are never followed: a 3xx is returned as the response (the dispatcher treats it
//    as a failure).
// 4. One deadline covers DNS, connecting, TLS, sending and reading (10 s by default), and at most
//    `maxBodyBytes` of the response body are read before the connection is closed.
//
// A fresh agent per request: no keep-alive socket can be reused for a different, unchecked target.

import http from "node:http";
import https from "node:https";
import type { LookupFunction } from "node:net";
import {
  checkWebhookTarget,
  DEFAULT_WEBHOOK_TARGET_POLICY,
  type HostResolver,
  type ResolvedAddress,
  type WebhookTargetPolicy,
  type WebhookTargetProblem,
} from "@centrava/core/webhooks";

export const DEFAULT_TIMEOUT_MS = 10_000;
/** What the delivery log keeps of a response body (webhooks.md §5). */
export const DEFAULT_MAX_BODY_BYTES = 2048;
const MAX_RESPONSE_HEADER_BYTES = 16 * 1024;

export interface SafeFetchRequest {
  url: string;
  headers: Readonly<Record<string, string>>;
  /** Sent as is (the signed bytes). */
  body: string | Uint8Array;
}

export interface SafeFetchOptions {
  policy?: WebhookTargetPolicy;
  resolver?: HostResolver;
  timeoutMs?: number;
  maxBodyBytes?: number;
}

export type SafeFetchResult =
  | {
      kind: "response";
      status: number;
      headers: Record<string, string>;
      /** The first `maxBodyBytes` of the body, decoded as UTF-8 (invalid bytes replaced). */
      body: string;
      /** True when the body was longer and the rest was not read. */
      truncated: boolean;
      address: string;
      durationMs: number;
    }
  /** The URL or its address is not allowed; nothing was sent. */
  | { kind: "refused"; problem: WebhookTargetProblem; durationMs: number }
  /** Sending failed after the target was accepted. */
  | { kind: "failed"; reason: "timeout" | "connection" | "tls"; message: string; durationMs: number };

/** A lookup that answers with the checked address only, whatever name it is asked for. */
function pinnedLookup(target: ResolvedAddress): LookupFunction {
  return (_hostname, options, callback) => {
    if (options.all === true) {
      (callback as (error: null, addresses: { address: string; family: number }[]) => void)(null, [
        { address: target.address, family: target.family },
      ]);
    } else {
      callback(null, target.address, target.family);
    }
  };
}

const TLS_ERROR = /^(ERR_TLS_|ERR_SSL_|CERT_|DEPTH_ZERO_|SELF_SIGNED_|UNABLE_TO_|HOSTNAME_MISMATCH|ERR_OSSL)/;

function failureReason(error: unknown, signal: AbortSignal): "timeout" | "connection" | "tls" {
  if (signal.aborted) return "timeout";
  const code = (error as { code?: unknown } | null)?.code;
  if (typeof code === "string" && TLS_ERROR.test(code)) return "tls";
  const message = error instanceof Error ? error.message : "";
  return /SSL|TLS|certificate|wrong version number/i.test(message) ? "tls" : "connection";
}

export async function safeFetch(request: SafeFetchRequest, options: SafeFetchOptions = {}): Promise<SafeFetchResult> {
  const started = performance.now();
  const elapsed = () => Math.round(performance.now() - started);
  const signal = AbortSignal.timeout(options.timeoutMs ?? DEFAULT_TIMEOUT_MS);
  const maxBodyBytes = options.maxBodyBytes ?? DEFAULT_MAX_BODY_BYTES;

  const checked = await checkWebhookTarget(request.url, {
    policy: options.policy ?? DEFAULT_WEBHOOK_TARGET_POLICY,
    ...(options.resolver === undefined ? {} : { resolver: options.resolver }),
    signal,
  });
  if (!checked.ok) {
    return checked.error === "timeout"
      ? { kind: "failed", reason: "timeout", message: "DNS lookup timed out", durationMs: elapsed() }
      : { kind: "refused", problem: checked.error, durationMs: elapsed() };
  }
  const { target, address } = checked.value;
  const body = typeof request.body === "string" ? Buffer.from(request.body, "utf8") : request.body;
  const transport = target.url.protocol === "https:" ? https : http;

  return new Promise<SafeFetchResult>((resolve) => {
    let settled = false;
    const finish = (result: SafeFetchResult) => {
      if (settled) return;
      settled = true;
      resolve(result);
    };
    const fail = (error: unknown) =>
      finish({
        kind: "failed",
        reason: failureReason(error, signal),
        message: error instanceof Error ? error.message : String(error),
        durationMs: elapsed(),
      });

    const outgoing = transport.request(
      {
        method: "POST",
        hostname: target.host,
        port: target.port,
        path: `${target.url.pathname}${target.url.search}`,
        headers: { ...request.headers, host: target.url.host, "content-length": String(body.byteLength) },
        lookup: pinnedLookup(address),
        agent: false,
        signal,
        maxHeaderSize: MAX_RESPONSE_HEADER_BYTES,
      },
      (response) => {
        const chunks: Buffer[] = [];
        let received = 0;
        let truncated = false;
        const done = () =>
          finish({
            kind: "response",
            status: response.statusCode ?? 0,
            headers: Object.fromEntries(
              Object.entries(response.headers).map(([name, value]) => [
                name,
                Array.isArray(value) ? value.join(", ") : (value ?? ""),
              ]),
            ),
            body: Buffer.concat(chunks).subarray(0, maxBodyBytes).toString("utf8"),
            truncated,
            address: address.address,
            durationMs: elapsed(),
          });
        response.on("data", (chunk: Buffer) => {
          if (truncated) return;
          chunks.push(chunk);
          received += chunk.length;
          if (received > maxBodyBytes) {
            truncated = true;
            done();
            // Enough for the log: stop reading instead of downloading the rest.
            outgoing.destroy();
          }
        });
        response.on("end", done);
        response.on("error", fail);
        response.on("aborted", () => fail(new Error("response aborted")));
      },
    );
    outgoing.on("error", fail);
    outgoing.end(body);
  });
}
