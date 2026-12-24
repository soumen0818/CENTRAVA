import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { createSecretBox, SECRET_BOX_VERSION, type SecretBoxContext, SecretBoxError } from "./secret-box.js";
import { generateWebhookSecret } from "./signing.js";

const KEK = "test-only-kek-0123456789abcdef0123456789abcd";
const CONTEXT: SecretBoxContext = {
  orgId: "0190a0b0-0000-7000-8000-000000000001",
  environment: "testnet",
  endpointId: "0190a0b0-0000-7000-8000-000000000002",
};

describe("createSecretBox", () => {
  const box = createSecretBox(KEK);

  it("opens what it sealed", () => {
    const secret = generateWebhookSecret();
    expect(box.open(box.seal(secret, CONTEXT), CONTEXT)).toBe(secret);
  });

  it("round-trips any text", () => {
    fc.assert(
      fc.property(fc.string({ minLength: 1, maxLength: 200 }), (secret) => {
        expect(box.open(box.seal(secret, CONTEXT), CONTEXT)).toBe(secret);
      }),
    );
  });

  it("never stores the secret or its base64 in the blob", () => {
    const secret = generateWebhookSecret();
    const blob = Buffer.from(box.seal(secret, CONTEXT));
    expect(blob.includes(Buffer.from(secret))).toBe(false);
    expect(blob.includes(Buffer.from(secret.slice("whsec_".length)))).toBe(false);
    expect(blob.includes(Buffer.from(secret.slice("whsec_".length), "base64"))).toBe(false);
  });

  it("uses a fresh data key and nonces every time", () => {
    const secret = generateWebhookSecret();
    const a = Buffer.from(box.seal(secret, CONTEXT));
    const b = Buffer.from(box.seal(secret, CONTEXT));
    expect(a.equals(b)).toBe(false);
    expect(a[0]).toBe(SECRET_BOX_VERSION);
  });

  it.each([
    ["organization", { ...CONTEXT, orgId: "0190a0b0-0000-7000-8000-000000000009" }],
    ["environment", { ...CONTEXT, environment: "mainnet" }],
    ["endpoint", { ...CONTEXT, endpointId: "0190a0b0-0000-7000-8000-000000000009" }],
  ])("refuses a blob moved to another %s", (_name, other) => {
    const blob = box.seal(generateWebhookSecret(), CONTEXT);
    expect(() => box.open(blob, other)).toThrow(SecretBoxError);
  });

  it("refuses another KEK", () => {
    const blob = box.seal(generateWebhookSecret(), CONTEXT);
    const other = createSecretBox("another-test-kek-0123456789abcdef0123456789");
    expect(() => other.open(blob, CONTEXT)).toThrow(SecretBoxError);
  });

  it("refuses any single flipped bit", () => {
    const blob = box.seal(generateWebhookSecret(), CONTEXT);
    for (let index = 0; index < blob.length; index++) {
      const tampered = Uint8Array.from(blob);
      tampered[index] = (tampered[index] ?? 0) ^ 0x01;
      expect(() => box.open(tampered, CONTEXT), `byte ${index}`).toThrow(SecretBoxError);
    }
  });

  it("refuses truncated blobs, extra bytes and unknown versions", () => {
    const blob = box.seal(generateWebhookSecret(), CONTEXT);
    expect(() => box.open(blob.subarray(0, 89), CONTEXT)).toThrow(SecretBoxError);
    expect(() => box.open(blob.subarray(0, blob.length - 1), CONTEXT)).toThrow(SecretBoxError);
    expect(() => box.open(Uint8Array.from([...blob, 0]), CONTEXT)).toThrow(SecretBoxError);
    const future = Uint8Array.from(blob);
    future[0] = SECRET_BOX_VERSION + 1;
    expect(() => box.open(future, CONTEXT)).toThrow(/unknown webhook secret blob version/);
  });

  it("refuses a short KEK, an empty secret and empty context parts", () => {
    expect(() => createSecretBox("too-short")).toThrow(TypeError);
    expect(() => box.seal("", CONTEXT)).toThrow(TypeError);
    expect(() => box.seal("x", { ...CONTEXT, endpointId: "" })).toThrow(TypeError);
    expect(() => box.seal("x", { ...CONTEXT, orgId: "a\0b" })).toThrow(TypeError);
  });
});
