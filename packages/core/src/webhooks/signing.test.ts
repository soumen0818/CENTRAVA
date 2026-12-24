// Standard Webhooks conformance (P6-T02): known-answer vectors from the reference library's own
// test suite, and the reference library (`standardwebhooks`, tests only) verifying what we sign
// and signing what we verify, for random secrets, ids and bodies.
import fc from "fast-check";
import { Webhook } from "standardwebhooks";
import { describe, expect, it } from "vitest";
import {
  generateWebhookSecret,
  parseWebhookSecret,
  signWebhook,
  verifyWebhook,
  WEBHOOK_SECRET_BYTES,
  WebhookVerificationError,
  type WebhookVerificationFailure,
  webhookHeaders,
} from "./index.js";

// From standard-webhooks/libraries/javascript/src/webhook.test.ts ("sign function works" and
// "sign signs a binary payload byte for byte"; the binary vector matches the Go library).
const VECTOR = {
  secret: "whsec_MfKQ9r8GKYqrTwjUPD8ILPZIo2LaLaSw",
  id: "msg_p5jXN8AQM9LWM0D4loKWxJek",
  timestamp: 1614265330,
  body: '{"test": 2432232314}',
  signature: "v1,g0hM9SsE+OTPJTGt/tmIKtSyZlE3uFJELVlNIOLJ1OE=",
  binaryBody: Uint8Array.from({ length: 256 }, (_, i) => i),
  binarySignature: "v1,sEcZ042G8Crqgxbybb3y0eDxQR3TcfYsk11I1XULhSI=",
};

const NOW = new Date(VECTOR.timestamp * 1000);

function failure(run: () => unknown): WebhookVerificationFailure | undefined {
  try {
    run();
  } catch (error) {
    if (error instanceof WebhookVerificationError) return error.reason;
    throw error;
  }
  return undefined;
}

const secretArbitrary = fc
  .uint8Array({ minLength: 24, maxLength: 64 })
  .map((bytes) => `whsec_${Buffer.from(bytes).toString("base64")}`);
const idArbitrary = fc.stringMatching(/^[\x21-\x7e]{1,64}$/);
const bodyArbitrary = fc.oneof(fc.string({ unit: "binary" }), fc.uint8Array({ maxLength: 512 }));

describe("signWebhook: reference vectors", () => {
  it("matches the reference signature for a JSON body", () => {
    expect(signWebhook({ ...VECTOR, secrets: [VECTOR.secret] })).toBe(VECTOR.signature);
  });

  it("signs a binary body byte for byte", () => {
    expect(signWebhook({ ...VECTOR, body: VECTOR.binaryBody, secrets: [VECTOR.secret] })).toBe(VECTOR.binarySignature);
  });

  it("signs only the viewed bytes of a Uint8Array", () => {
    const padded = new Uint8Array(260);
    padded.set(VECTOR.binaryBody, 2);
    const view = padded.subarray(2, 258);
    expect(signWebhook({ ...VECTOR, body: view, secrets: [VECTOR.secret] })).toBe(VECTOR.binarySignature);
  });

  it("signs a string as its UTF-8 bytes", () => {
    const body = '{"test": "ünïcödé ✓"}';
    expect(signWebhook({ ...VECTOR, body, secrets: [VECTOR.secret] })).toBe(
      signWebhook({ ...VECTOR, body: new TextEncoder().encode(body), secrets: [VECTOR.secret] }),
    );
  });

  it("verifies the reference vectors", () => {
    for (const [body, signature] of [
      [VECTOR.body, VECTOR.signature],
      [VECTOR.binaryBody, VECTOR.binarySignature],
    ] as const) {
      const headers = {
        "webhook-id": VECTOR.id,
        "webhook-timestamp": `${VECTOR.timestamp}`,
        "webhook-signature": signature,
      };
      expect(verifyWebhook({ body, headers, secrets: [VECTOR.secret], now: NOW })).toEqual({
        id: VECTOR.id,
        timestamp: VECTOR.timestamp,
      });
    }
  });
});

describe("interoperability with the reference library (standardwebhooks 1.4.2)", () => {
  it("the reference library verifies what we sign", () => {
    fc.assert(
      fc.property(secretArbitrary, idArbitrary, bodyArbitrary, (secret, id, body) => {
        const timestamp = Math.floor(Date.now() / 1000);
        const headers = webhookHeaders({ id, timestamp, body, secrets: [secret] });
        new Webhook(secret).verify(body, headers, { jsonParse: false });
      }),
    );
  });

  it("we verify what the reference library signs", () => {
    fc.assert(
      fc.property(secretArbitrary, idArbitrary, bodyArbitrary, (secret, id, body) => {
        const now = new Date();
        const headers = {
          "webhook-id": id,
          "webhook-timestamp": `${Math.floor(now.getTime() / 1000)}`,
          "webhook-signature": new Webhook(secret).sign(id, now, body),
        };
        expect(verifyWebhook({ body, headers, secrets: [secret], now }).id).toBe(id);
      }),
    );
  });

  it("our signature equals the reference library's for the same inputs", () => {
    fc.assert(
      fc.property(secretArbitrary, idArbitrary, bodyArbitrary, fc.nat(4_000_000_000), (secret, id, body, timestamp) => {
        expect(signWebhook({ id, timestamp, body, secrets: [secret] })).toBe(
          new Webhook(secret).sign(id, new Date(timestamp * 1000), body),
        );
      }),
    );
  });

  it("during a rotation both signatures are sent and the reference library accepts either secret", () => {
    const [current, previous] = [generateWebhookSecret(), generateWebhookSecret()];
    const timestamp = Math.floor(Date.now() / 1000);
    const headers = webhookHeaders({ id: "evt_1", timestamp, body: "{}", secrets: [current, previous] });
    expect(headers["webhook-signature"].split(" ")).toHaveLength(2);
    new Webhook(current).verify("{}", headers);
    new Webhook(previous).verify("{}", headers);
    expect(() => new Webhook(generateWebhookSecret()).verify("{}", headers)).toThrow();
  });
});

describe("verifyWebhook: refusals", () => {
  const secret = VECTOR.secret;
  const signed = (overrides: Partial<Record<string, string>> = {}) => ({
    "webhook-id": VECTOR.id,
    "webhook-timestamp": `${VECTOR.timestamp}`,
    "webhook-signature": VECTOR.signature,
    ...overrides,
  });
  const verify = (headers: Record<string, string | undefined>, body: string = VECTOR.body, now = NOW) =>
    failure(() => verifyWebhook({ body, headers, secrets: [secret], now }));

  it("refuses a changed body, id or timestamp, and the wrong secret", () => {
    expect(verify(signed(), `${VECTOR.body} `)).toBe("no_matching_signature");
    expect(verify(signed({ "webhook-id": "msg_other" }))).toBe("no_matching_signature");
    expect(verify(signed({ "webhook-timestamp": `${VECTOR.timestamp + 1}` }))).toBe("no_matching_signature");
    expect(
      failure(() =>
        verifyWebhook({ body: VECTOR.body, headers: signed(), secrets: [generateWebhookSecret()], now: NOW }),
      ),
    ).toBe("no_matching_signature");
  });

  it("allows exactly 5 minutes of clock difference either way, and no more", () => {
    const at = (seconds: number) => new Date((VECTOR.timestamp + seconds) * 1000);
    expect(verify(signed(), VECTOR.body, at(300))).toBeUndefined();
    expect(verify(signed(), VECTOR.body, at(-300))).toBeUndefined();
    expect(verify(signed(), VECTOR.body, at(301))).toBe("timestamp_too_old");
    expect(verify(signed(), VECTOR.body, at(-301))).toBe("timestamp_too_new");
  });

  it("refuses missing, repeated or malformed headers", () => {
    expect(verify(signed({ "webhook-signature": undefined }))).toBe("missing_headers");
    expect(verify({ ...signed(), "webhook-id": undefined })).toBe("missing_headers");
    expect(verify(signed({ "webhook-id": "has space" }))).toBe("missing_headers");
    expect(verify(signed({ "webhook-timestamp": "1614265330abc" }))).toBe("invalid_timestamp");
    expect(verify(signed({ "webhook-timestamp": "-1" }))).toBe("invalid_timestamp");
    const repeated = { ...signed(), "webhook-signature": [VECTOR.signature, VECTOR.signature] };
    expect(failure(() => verifyWebhook({ body: VECTOR.body, headers: repeated, secrets: [secret], now: NOW }))).toBe(
      "missing_headers",
    );
  });

  it("reads headers in any case", () => {
    const upper = {
      "Webhook-Id": VECTOR.id,
      "WEBHOOK-TIMESTAMP": `${VECTOR.timestamp}`,
      "Webhook-Signature": VECTOR.signature,
    };
    expect(verify(upper)).toBeUndefined();
  });

  it("skips malformed and unknown-version entries but accepts a valid one among them", () => {
    const valid = VECTOR.signature;
    expect(verify(signed({ "webhook-signature": `v1 v1,not-base64! v2,${valid.slice(3)} ${valid}` }))).toBeUndefined();
    expect(verify(signed({ "webhook-signature": `v2,${valid.slice(3)}` }))).toBe("no_matching_signature");
    expect(verify(signed({ "webhook-signature": "v1," }))).toBe("no_matching_signature");
  });

  it("looks at no more than 10 signatures", () => {
    const junk = Array.from({ length: 10 }, () => "v1,Ceo5qEr07ixe2NLpvHk3FH9bwy/WavXrAFQ/9tdO6mc=").join(" ");
    expect(verify(signed({ "webhook-signature": `${junk} ${VECTOR.signature}` }))).toBe("no_matching_signature");
  });
});

describe("secrets", () => {
  it("generates whsec_ + base64 of 32 random bytes", () => {
    const secrets = new Set(Array.from({ length: 50 }, generateWebhookSecret));
    expect(secrets.size).toBe(50);
    for (const secret of secrets) {
      expect(secret).toMatch(/^whsec_[A-Za-z0-9+/]{43}=$/);
      expect(parseWebhookSecret(secret)).toHaveLength(WEBHOOK_SECRET_BYTES);
    }
  });

  it("refuses malformed secrets", () => {
    for (const bad of [
      "",
      "MfKQ9r8GKYqrTwjUPD8ILPZIo2LaLaSw", // no prefix: ours always carry it
      "whsec_",
      "whsec_c2hvcnQ=", // 5 bytes
      `whsec_${Buffer.alloc(65).toString("base64")}`,
      "whsec_MfKQ9r8GKYqrTwjUPD8ILPZIo2LaLaS!",
      "whsec_MfKQ9r8GKYqrTwjUPD8ILPZIo2LaLaSw ",
    ]) {
      expect(() => parseWebhookSecret(bad), bad).toThrow(TypeError);
    }
  });

  it("signs with one or two secrets only", () => {
    const message = { id: "evt_1", timestamp: 1, body: "{}" };
    expect(() => signWebhook({ ...message, secrets: [] })).toThrow(TypeError);
    const three = [generateWebhookSecret(), generateWebhookSecret(), generateWebhookSecret()];
    expect(() => signWebhook({ ...message, secrets: three })).toThrow(TypeError);
  });

  it("refuses ids and timestamps that would make the signed content ambiguous", () => {
    const base = { timestamp: 1, body: "{}", secrets: [VECTOR.secret] };
    for (const id of ["", "a b", "x".repeat(256), "é"])
      expect(() => signWebhook({ ...base, id }), id).toThrow(TypeError);
    for (const timestamp of [-1, 1.5, Number.NaN]) {
      expect(() => signWebhook({ ...base, id: "evt_1", timestamp }), `${timestamp}`).toThrow(TypeError);
    }
  });
});
