// Webhook signing and verification, following the Standard Webhooks specification (ADR-0010,
// webhooks.md §4). The signature is HMAC-SHA256 over `{webhook-id}.{webhook-timestamp}.{body}`
// with the endpoint's secret, sent as `v1,<base64>`. During a secret rotation both secrets sign,
// and the header carries both signatures separated by a space.
//
// The body is signed byte for byte: sign exactly the bytes you send, and verify exactly the bytes
// you received (before any JSON parsing).
import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";

export const WEBHOOK_SECRET_PREFIX = "whsec_";
/** Random bytes in a secret we generate (the spec allows 24 to 64). */
export const WEBHOOK_SECRET_BYTES = 32;
const MIN_SECRET_BYTES = 24;
const MAX_SECRET_BYTES = 64;
/** Receivers reject a timestamp further than this from their clock (spec default: 5 minutes). */
export const WEBHOOK_TOLERANCE_SECONDS = 300;
/** At most this many secrets sign one message (the current one and the one being rotated out). */
export const MAX_SIGNING_SECRETS = 2;
/** Signatures looked at in a received header; the rest are ignored (bounds the work per request). */
const MAX_RECEIVED_SIGNATURES = 10;
const SIGNATURE_BYTES = 32;
const MAX_ID_LENGTH = 255;
/** Printable ASCII without spaces: the id is a header value and part of the signed content. */
const ID_PATTERN = /^[\x21-\x7e]+$/;
const TIMESTAMP_PATTERN = /^[0-9]{1,15}$/;

export type WebhookBody = string | Uint8Array;

export interface WebhookHeaders {
  "webhook-id": string;
  "webhook-timestamp": string;
  "webhook-signature": string;
}

/** A new endpoint secret: `whsec_` + base64 of 32 random bytes. Show it once, store it encrypted. */
export function generateWebhookSecret(): string {
  return WEBHOOK_SECRET_PREFIX + randomBytes(WEBHOOK_SECRET_BYTES).toString("base64");
}

/** The key bytes of a `whsec_…` secret. Throws if the secret is malformed. */
export function parseWebhookSecret(secret: string): Uint8Array {
  if (typeof secret !== "string" || !secret.startsWith(WEBHOOK_SECRET_PREFIX)) {
    throw new TypeError(`A webhook secret starts with "${WEBHOOK_SECRET_PREFIX}".`);
  }
  const encoded = secret.slice(WEBHOOK_SECRET_PREFIX.length);
  const key = Buffer.from(encoded, "base64");
  // Node ignores characters outside the alphabet; re-encoding catches them and any non-canonical form.
  if (key.toString("base64") !== encoded) throw new TypeError("A webhook secret is base64 after its prefix.");
  if (key.length < MIN_SECRET_BYTES || key.length > MAX_SECRET_BYTES) {
    throw new TypeError(`A webhook secret holds ${MIN_SECRET_BYTES} to ${MAX_SECRET_BYTES} bytes.`);
  }
  return new Uint8Array(key);
}

function bodyBytes(body: WebhookBody): Uint8Array {
  if (typeof body === "string") return Buffer.from(body, "utf8");
  if (body instanceof Uint8Array) return body;
  throw new TypeError("A webhook body is a string or bytes.");
}

function assertId(id: string): void {
  if (typeof id !== "string" || id.length > MAX_ID_LENGTH || !ID_PATTERN.test(id)) {
    throw new TypeError("A webhook id is 1 to 255 printable ASCII characters without spaces.");
  }
}

function assertTimestamp(timestamp: number): void {
  if (!Number.isSafeInteger(timestamp) || timestamp < 0) {
    throw new TypeError("A webhook timestamp is a whole number of seconds since the Unix epoch.");
  }
}

function hmac(key: Uint8Array, id: string, timestamp: number, body: Uint8Array): Buffer {
  return createHmac("sha256", key).update(`${id}.${timestamp}.`, "utf8").update(body).digest();
}

/**
 * The `webhook-signature` value for a message: one `v1,<base64>` per secret, space-separated.
 * `secrets` lists the current secret first, then (during a rotation) the previous one.
 */
export function signWebhook(message: {
  id: string;
  /** Unix seconds; sign each delivery attempt with the current time. */
  timestamp: number;
  body: WebhookBody;
  secrets: readonly string[];
}): string {
  assertId(message.id);
  assertTimestamp(message.timestamp);
  if (message.secrets.length === 0 || message.secrets.length > MAX_SIGNING_SECRETS) {
    throw new TypeError(`A webhook is signed with 1 to ${MAX_SIGNING_SECRETS} secrets.`);
  }
  const body = bodyBytes(message.body);
  return message.secrets
    .map((secret) => `v1,${hmac(parseWebhookSecret(secret), message.id, message.timestamp, body).toString("base64")}`)
    .join(" ");
}

/** The three Standard Webhooks headers for a message. */
export function webhookHeaders(message: Parameters<typeof signWebhook>[0]): WebhookHeaders {
  return {
    "webhook-id": message.id,
    "webhook-timestamp": String(message.timestamp),
    "webhook-signature": signWebhook(message),
  };
}

export type WebhookVerificationFailure =
  "missing_headers" | "invalid_timestamp" | "timestamp_too_old" | "timestamp_too_new" | "no_matching_signature";

export class WebhookVerificationError extends Error {
  override readonly name = "WebhookVerificationError";
  readonly reason: WebhookVerificationFailure;

  constructor(reason: WebhookVerificationFailure) {
    super(`Webhook verification failed: ${reason.replaceAll("_", " ")}.`);
    this.reason = reason;
  }
}

function header(headers: Readonly<Record<string, string | readonly string[] | undefined>>, name: string) {
  for (const [key, value] of Object.entries(headers)) {
    if (key.toLowerCase() !== name) continue;
    if (typeof value === "string") return value;
    // A repeated header is ambiguous: refuse it rather than pick one.
    return undefined;
  }
  return undefined;
}

/**
 * Checks a received webhook: the timestamp is within the tolerance of `now`, and one of the
 * `v1` signatures matches one of `secrets` (compared in constant time). Throws
 * `WebhookVerificationError` otherwise. Returns the id (deduplicate on it) and the timestamp.
 */
export function verifyWebhook(message: {
  /** The raw body as received. */
  body: WebhookBody;
  /** Request headers, any case (Node's `IncomingHttpHeaders` fits). */
  headers: Readonly<Record<string, string | readonly string[] | undefined>>;
  secrets: readonly string[];
  /** Defaults to the current time. */
  now?: Date;
  toleranceSeconds?: number;
}): { id: string; timestamp: number } {
  const id = header(message.headers, "webhook-id");
  const timestampHeader = header(message.headers, "webhook-timestamp");
  const signatureHeader = header(message.headers, "webhook-signature");
  if (id === undefined || timestampHeader === undefined || signatureHeader === undefined) {
    throw new WebhookVerificationError("missing_headers");
  }
  if (id.length > MAX_ID_LENGTH || !ID_PATTERN.test(id)) throw new WebhookVerificationError("missing_headers");
  if (!TIMESTAMP_PATTERN.test(timestampHeader)) throw new WebhookVerificationError("invalid_timestamp");

  const timestamp = Number(timestampHeader);
  const now = Math.floor((message.now ?? new Date()).getTime() / 1000);
  const tolerance = message.toleranceSeconds ?? WEBHOOK_TOLERANCE_SECONDS;
  if (now - timestamp > tolerance) throw new WebhookVerificationError("timestamp_too_old");
  if (timestamp - now > tolerance) throw new WebhookVerificationError("timestamp_too_new");

  const body = bodyBytes(message.body);
  const expected = message.secrets.map((secret) => hmac(parseWebhookSecret(secret), id, timestamp, body));
  const received = signatureHeader
    .split(" ")
    .slice(0, MAX_RECEIVED_SIGNATURES)
    .flatMap((entry) => {
      if (!entry.startsWith("v1,")) return [];
      const encoded = entry.slice(3);
      const bytes = Buffer.from(encoded, "base64");
      return bytes.length === SIGNATURE_BYTES && bytes.toString("base64") === encoded ? [bytes] : [];
    });
  // Compare every pair (no early exit), so timing does not tell which secret or entry matched.
  let matched = false;
  for (const signature of received) {
    for (const candidate of expected) matched = timingSafeEqual(signature, candidate) || matched;
  }
  if (!matched) throw new WebhookVerificationError("no_matching_signature");
  return { id, timestamp };
}
