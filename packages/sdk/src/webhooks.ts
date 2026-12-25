// `@centrava/sdk/webhooks`: checks that a webhook really comes from Centrava, following the Standard
// Webhooks specification. The signature is HMAC-SHA256 over `{id}.{timestamp}.{body}` with the
// endpoint's secret. It covers the raw bytes, so verify before any JSON parsing.
//
// Its own entry point because it needs `node:crypto` (Node.js, Bun, Deno), which the client does not.
import { createHmac, timingSafeEqual } from "node:crypto";
import { WebhookVerificationError } from "./errors.js";
import type { WebhookEvent } from "./events.js";

export { WebhookVerificationError, type WebhookVerificationFailure } from "./errors.js";
export type {
  CentravaEvent,
  DepositSnapshot,
  ExceptionSnapshot,
  OutflowSnapshot,
  WebhookEvent,
} from "./events.js";

const SECRET_PREFIX = "whsec_";
const MIN_SECRET_BYTES = 24;
const MAX_SECRET_BYTES = 64;
const DEFAULT_TOLERANCE_SECONDS = 300;
/** Signatures looked at in one request; the rest are ignored, which bounds the work. */
const MAX_SIGNATURES = 10;
const SIGNATURE_BYTES = 32;
const ID = /^[\x21-\x7e]{1,255}$/;
const TIMESTAMP = /^[0-9]{1,15}$/;

export interface VerifyWebhookOptions {
  /** The request body exactly as received: a string or bytes, never the parsed JSON. */
  payload: string | Uint8Array;
  /** The request's headers: Node's `req.headers`, or a `Headers` object. */
  headers: Headers | Readonly<Record<string, string | readonly string[] | undefined>>;
  /** The endpoint's `whsec_…` secret. Several while you change secrets: any of them may match. */
  secret: string | readonly string[];
  /** How far the timestamp may be from the clock, against replayed requests. Default: 300. */
  toleranceSeconds?: number | undefined;
  /** The current time, for tests. */
  now?: Date | undefined;
}

/**
 * Returns the event, or throws `WebhookVerificationError` when the request is not genuine. A wrong
 * argument (no secret, a parsed body) is a `TypeError`: a mistake in the receiver, not an attack.
 *
 * The same event can arrive more than once: remember `event.id`, and skip those already handled.
 */
export function verifyWebhook(options: VerifyWebhookOptions): WebhookEvent {
  const body = bodyBytes(options.payload);
  const secrets = typeof options.secret === "string" ? [options.secret] : options.secret;
  if (!Array.isArray(secrets) || secrets.length === 0) throw new TypeError("secret is missing");
  const keys = secrets.map(secretKey);
  const tolerance = options.toleranceSeconds ?? DEFAULT_TOLERANCE_SECONDS;
  // NaN would make every comparison below false, and so accept any timestamp.
  if (!Number.isFinite(tolerance) || tolerance < 0) throw new TypeError("toleranceSeconds must be 0 or more");
  const now = Math.floor((options.now ?? new Date()).getTime() / 1000);
  if (Number.isNaN(now)) throw new TypeError("now must be a valid Date");

  const id = header(options.headers, "webhook-id");
  const sentAt = header(options.headers, "webhook-timestamp");
  const signatures = header(options.headers, "webhook-signature");
  if (id === undefined || sentAt === undefined || signatures === undefined || !ID.test(id)) {
    throw new WebhookVerificationError("missing_headers");
  }
  if (!TIMESTAMP.test(sentAt)) throw new WebhookVerificationError("invalid_timestamp");
  const timestamp = Number(sentAt);
  if (now - timestamp > tolerance) throw new WebhookVerificationError("timestamp_too_old");
  if (timestamp - now > tolerance) throw new WebhookVerificationError("timestamp_too_new");

  const expected = keys.map((key) => createHmac("sha256", key).update(`${id}.${timestamp}.`).update(body).digest());
  // Every pair is compared, without an early exit, so timing does not tell what matched.
  let matched = false;
  for (const signature of receivedSignatures(signatures)) {
    for (const candidate of expected) matched = timingSafeEqual(signature, candidate) || matched;
  }
  if (!matched) throw new WebhookVerificationError("no_matching_signature");
  return parseEvent(body);
}

function bodyBytes(payload: string | Uint8Array): Uint8Array {
  if (typeof payload === "string") return Buffer.from(payload, "utf8");
  if (payload instanceof Uint8Array) return payload;
  throw new TypeError(
    "payload must be the raw request body (a string or bytes), not parsed JSON. With Express, use express.raw({ type: 'application/json' }) on this route.",
  );
}

/** The messages never contain the secret. */
function secretKey(secret: string): Uint8Array {
  if (typeof secret !== "string" || !secret.startsWith(SECRET_PREFIX)) {
    throw new TypeError(`a webhook secret starts with "${SECRET_PREFIX}"`);
  }
  const encoded = secret.slice(SECRET_PREFIX.length);
  const key = Buffer.from(encoded, "base64");
  // Node skips characters outside the alphabet; encoding again catches them.
  if (key.toString("base64") !== encoded || key.length < MIN_SECRET_BYTES || key.length > MAX_SECRET_BYTES) {
    throw new TypeError("the webhook secret is incomplete or has extra characters: copy it again");
  }
  return key;
}

function header(headers: VerifyWebhookOptions["headers"], name: string): string | undefined {
  if (headers instanceof Headers) return headers.get(name) ?? undefined;
  const values = Object.entries(headers).filter(([key]) => key.toLowerCase() === name);
  // A repeated header is ambiguous: refuse it rather than pick one.
  const value = values.length === 1 ? values[0]?.[1] : undefined;
  return typeof value === "string" ? value : undefined;
}

function receivedSignatures(value: string): Buffer[] {
  return value
    .split(" ")
    .slice(0, MAX_SIGNATURES)
    .flatMap((entry) => {
      if (!entry.startsWith("v1,")) return [];
      const encoded = entry.slice(3);
      const bytes = Buffer.from(encoded, "base64");
      return bytes.length === SIGNATURE_BYTES && bytes.toString("base64") === encoded ? [bytes] : [];
    });
}

function parseEvent(body: Uint8Array): WebhookEvent {
  try {
    const event = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(body)) as Partial<WebhookEvent> | null;
    if (typeof event?.id === "string" && typeof event.type === "string") return event as WebhookEvent;
  } catch {
    // Reported below, without the body.
  }
  throw new WebhookVerificationError("invalid_payload");
}
