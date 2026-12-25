// The same reference vectors as packages/core's signer, and the Standard Webhooks reference library
// (tests only) signing what we verify.
import fc from "fast-check";
import { Webhook } from "standardwebhooks";
import { describe, expect, expectTypeOf, it } from "vitest";
import { type VerifyWebhookOptions, verifyWebhook, WebhookVerificationError } from "./webhooks.js";

// From standard-webhooks/libraries/javascript/src/webhook.test.ts.
const VECTOR = {
  secret: "whsec_MfKQ9r8GKYqrTwjUPD8ILPZIo2LaLaSw",
  id: "msg_p5jXN8AQM9LWM0D4loKWxJek",
  timestamp: 1614265330,
  body: '{"test": 2432232314}',
  signature: "v1,g0hM9SsE+OTPJTGt/tmIKtSyZlE3uFJELVlNIOLJ1OE=",
  binaryBody: Uint8Array.from({ length: 256 }, (_, i) => i),
  binarySignature: "v1,sEcZ042G8Crqgxbybb3y0eDxQR3TcfYsk11I1XULhSI=",
};
const SECRET = VECTOR.secret;
const OTHER_SECRET = `whsec_${Buffer.alloc(32, 7).toString("base64")}`;
const NOW = new Date(VECTOR.timestamp * 1000);
const EVENT = { id: "evt_1", object: "event", type: "deposit.credited", data: { object: { amount: "1" } } };
const BODY = JSON.stringify(EVENT);

const sign = (body: string | Buffer, secret = SECRET, id = "evt_1") => ({
  "webhook-id": id,
  "webhook-timestamp": String(VECTOR.timestamp),
  "webhook-signature": new Webhook(secret).sign(id, NOW, body),
});
const verify = (options: Partial<VerifyWebhookOptions> = {}) =>
  verifyWebhook({ payload: BODY, headers: sign(BODY), secret: SECRET, now: NOW, ...options });
const refusal = (options: Partial<VerifyWebhookOptions>) => {
  try {
    verify(options);
  } catch (error) {
    if (error instanceof WebhookVerificationError) return error.reason;
    throw error;
  }
  return "accepted";
};

describe("genuine webhooks", () => {
  it("the reference vectors pass the signature check", () => {
    // Their bodies are not events, so the check after the signature is what refuses them.
    for (const [payload, signature] of [
      [VECTOR.body, VECTOR.signature],
      [VECTOR.binaryBody, VECTOR.binarySignature],
    ] as const) {
      const headers = {
        "webhook-id": VECTOR.id,
        "webhook-timestamp": String(VECTOR.timestamp),
        "webhook-signature": signature,
      };
      expect(refusal({ payload, headers })).toBe("invalid_payload");
      expect(refusal({ payload, headers, secret: OTHER_SECRET })).toBe("no_matching_signature");
    }
  });

  it("return the event, typed by its type", () => {
    const event = verify();
    expect(event).toEqual(EVENT);
    if (event.type === "deposit.credited") {
      expectTypeOf(event.data.object.customer).toEqualTypeOf<string | null>();
      expectTypeOf(event.data.object.amount).toEqualTypeOf<string>();
    }
    if (event.type === "reconciliation.completed")
      expectTypeOf(event.data.object.object).toEqualTypeOf<"reconciliation_run">();
    if (event.type === "webhook.ping") expectTypeOf(event.data.object.object).toEqualTypeOf<"webhook_endpoint">();
  });

  it("accepts what the reference library signs, for any secret, ID and text", () => {
    const secrets = fc
      .uint8Array({ minLength: 24, maxLength: 64 })
      .map((bytes) => `whsec_${Buffer.from(bytes).toString("base64")}`);
    fc.assert(
      fc.property(
        secrets,
        fc.stringMatching(/^[\x21-\x7e]{1,64}$/),
        fc.string({ unit: "binary" }),
        (secret, id, note) => {
          const body = JSON.stringify({ ...EVENT, note: note.toWellFormed() });
          const headers = sign(body, secret, id);
          expect(verify({ payload: body, headers, secret })).toMatchObject({ note: note.toWellFormed() });
          expect(verify({ payload: Buffer.from(body), headers: new Headers(headers), secret })).toMatchObject({
            id: "evt_1",
          });
        },
      ),
    );
  });

  it("either secret works while secrets change, on both sides", () => {
    expect(refusal({ secret: [OTHER_SECRET, SECRET] })).toBe("accepted");
    const both = `${sign(BODY, OTHER_SECRET)["webhook-signature"]} ${sign(BODY)["webhook-signature"]}`;
    expect(refusal({ headers: { ...sign(BODY), "webhook-signature": both } })).toBe("accepted");
  });
});

describe("refusals", () => {
  it("anything changed, or another secret", () => {
    expect(refusal({ payload: `${BODY} ` })).toBe("no_matching_signature");
    expect(refusal({ secret: OTHER_SECRET })).toBe("no_matching_signature");
    expect(refusal({ headers: { ...sign(BODY), "webhook-id": "evt_2" } })).toBe("no_matching_signature");
    const later = { ...sign(BODY), "webhook-timestamp": String(VECTOR.timestamp + 1) };
    expect(refusal({ headers: later })).toBe("no_matching_signature");
  });

  it("more than 5 minutes from the clock, either way", () => {
    const at = (seconds: number) => new Date((VECTOR.timestamp + seconds) * 1000);
    expect(refusal({ now: at(300) })).toBe("accepted");
    expect(refusal({ now: at(-300) })).toBe("accepted");
    expect(refusal({ now: at(301) })).toBe("timestamp_too_old");
    expect(refusal({ now: at(-301) })).toBe("timestamp_too_new");
  });

  it("missing, repeated or damaged headers", () => {
    const signature = sign(BODY)["webhook-signature"];
    const withHeaders = (changes: Record<string, string | string[] | undefined>) =>
      refusal({ headers: { ...sign(BODY), ...changes } });
    expect(refusal({ headers: {} })).toBe("missing_headers");
    expect(withHeaders({ "webhook-signature": undefined })).toBe("missing_headers");
    expect(withHeaders({ "webhook-signature": [signature, signature] })).toBe("missing_headers");
    expect(withHeaders({ "Webhook-Signature": signature })).toBe("missing_headers"); // the same name twice
    expect(withHeaders({ "webhook-id": "has space" })).toBe("missing_headers");
    expect(withHeaders({ "webhook-timestamp": "1e9" })).toBe("invalid_timestamp");
    expect(withHeaders({ "webhook-signature": signature.replace("v1,", "v2,") })).toBe("no_matching_signature");
    expect(withHeaders({ "webhook-signature": "v1, v1,x v1" })).toBe("no_matching_signature");
    const junk = `${"v1,Ceo5qEr07ixe2NLpvHk3FH9bwy/WavXrAFQ/9tdO6mc= ".repeat(10)}${signature}`;
    expect(withHeaders({ "webhook-signature": junk })).toBe("no_matching_signature");
  });

  it("a signed body that is not an event", () => {
    for (const body of ["null", "[]", "{}", "not json", '{"id":1,"type":"x"}']) {
      expect(refusal({ payload: body, headers: sign(body) }), body).toBe("invalid_payload");
    }
  });
});

describe("mistakes in the receiver are TypeErrors, so they are not mistaken for attacks", () => {
  it("explains a parsed body", () => {
    expect(() => verify({ payload: EVENT as unknown as string })).toThrow(/express\.raw/);
  });

  it("explains a bad secret without repeating it", () => {
    for (const secret of [undefined, [], "", SECRET.slice(6), `${SECRET} `, "whsec_c2hvcnQ="]) {
      expect(() => verify({ secret: secret as string }), String(secret)).toThrow(TypeError);
    }
    expect(() => verify({ secret: `${SECRET} ` })).not.toThrow(new RegExp(SECRET.slice(6, 20)));
  });

  it("refuses settings that would switch the time check off", () => {
    for (const toleranceSeconds of [Number.NaN, Number.POSITIVE_INFINITY, -1]) {
      expect(() => verify({ toleranceSeconds })).toThrow(TypeError);
    }
    expect(() => verify({ now: new Date("nonsense") })).toThrow(TypeError);
  });
});
