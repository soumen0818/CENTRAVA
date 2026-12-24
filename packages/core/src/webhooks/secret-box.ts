// Envelope encryption for webhook endpoint secrets at rest (security-architecture.md §3).
//
// The secret is encrypted with a fresh random data key (AES-256-GCM); the data key is encrypted
// ("wrapped") with the key-encryption key (KEK), derived from `WEBHOOK_SECRET_KEK` with HKDF-SHA256.
// Only the wrapped data key is stored, next to the ciphertext. The KEK never touches the database,
// so a database dump alone reveals no secret, and moving the KEK into a KMS later changes only the
// wrapping step.
//
// Both layers authenticate the endpoint the secret belongs to (organization, environment, endpoint
// ID) as additional data: a ciphertext copied onto another endpoint's row does not decrypt.
//
// Blob layout (all lengths fixed except the last field):
//   version (1) | key nonce (12) | wrapped data key (32) | key tag (16) | data nonce (12) | data tag (16) | ciphertext
import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from "node:crypto";

/** Format and KEK version written today. A future KEK (rotation, KMS) gets a new number. */
export const SECRET_BOX_VERSION = 1;
/** The shortest `WEBHOOK_SECRET_KEK` accepted (the environment schemas ask for the same). */
export const MIN_KEK_LENGTH = 32;

const KEY_BYTES = 32;
const NONCE_BYTES = 12;
const TAG_BYTES = 16;
const HEADER_BYTES = 1 + NONCE_BYTES + KEY_BYTES + TAG_BYTES + NONCE_BYTES + TAG_BYTES;
const HKDF_SALT = "centrava/webhook-secret-kek";

/** Whose secret this is; bound into the ciphertext so it cannot be moved to another endpoint. */
export interface SecretBoxContext {
  orgId: string;
  environment: string;
  endpointId: string;
}

/** Thrown when a blob does not decrypt: tampered, another endpoint's, another KEK, or unknown version. */
export class SecretBoxError extends Error {
  override readonly name = "SecretBoxError";
}

export interface SecretBox {
  seal(secret: string, context: SecretBoxContext): Uint8Array;
  open(blob: Uint8Array, context: SecretBoxContext): string;
}

function additionalData(layer: "key" | "data", context: SecretBoxContext): Buffer {
  for (const part of [context.orgId, context.environment, context.endpointId]) {
    if (part.length === 0 || part.includes("\0")) throw new TypeError("secret box context parts must be non-empty");
  }
  return Buffer.from(
    `centrava:webhook-secret:v${SECRET_BOX_VERSION}:${layer}\0${context.orgId}\0${context.environment}\0${context.endpointId}`,
    "utf8",
  );
}

function encrypt(key: Uint8Array, plaintext: Uint8Array, aad: Buffer) {
  const nonce = randomBytes(NONCE_BYTES);
  const cipher = createCipheriv("aes-256-gcm", key, nonce, { authTagLength: TAG_BYTES });
  cipher.setAAD(aad);
  const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  return { nonce, ciphertext, tag: cipher.getAuthTag() };
}

function decrypt(key: Uint8Array, nonce: Uint8Array, ciphertext: Uint8Array, tag: Uint8Array, aad: Buffer): Buffer {
  const decipher = createDecipheriv("aes-256-gcm", key, nonce, { authTagLength: TAG_BYTES });
  decipher.setAAD(aad);
  decipher.setAuthTag(tag);
  try {
    return Buffer.concat([decipher.update(ciphertext), decipher.final()]);
  } catch {
    throw new SecretBoxError("the webhook secret does not decrypt with this key for this endpoint");
  }
}

/**
 * A secret box keyed by `kek` (the `WEBHOOK_SECRET_KEK` value, at least 32 characters). The API
 * seals new secrets; the worker opens them to sign deliveries.
 */
export function createSecretBox(kek: string): SecretBox {
  if (kek.length < MIN_KEK_LENGTH) throw new TypeError(`the KEK must be at least ${MIN_KEK_LENGTH} characters`);
  const wrappingKey = new Uint8Array(
    hkdfSync("sha256", Buffer.from(kek, "utf8"), HKDF_SALT, `kek-v${SECRET_BOX_VERSION}`, KEY_BYTES),
  );

  return {
    seal(secret, context) {
      if (secret.length === 0) throw new TypeError("nothing to seal");
      const dataKey = randomBytes(KEY_BYTES);
      try {
        const wrapped = encrypt(wrappingKey, dataKey, additionalData("key", context));
        const data = encrypt(dataKey, Buffer.from(secret, "utf8"), additionalData("data", context));
        return new Uint8Array(
          Buffer.concat([
            Buffer.of(SECRET_BOX_VERSION),
            wrapped.nonce,
            wrapped.ciphertext,
            wrapped.tag,
            data.nonce,
            data.tag,
            data.ciphertext,
          ]),
        );
      } finally {
        dataKey.fill(0);
      }
    },

    open(blob, context) {
      if (blob.length <= HEADER_BYTES) throw new SecretBoxError("the webhook secret blob is too short");
      if (blob[0] !== SECRET_BOX_VERSION) throw new SecretBoxError(`unknown webhook secret blob version ${blob[0]}`);
      let offset = 1;
      const take = (length: number) => {
        const part = blob.subarray(offset, offset + length);
        offset += length;
        return part;
      };
      const keyNonce = take(NONCE_BYTES);
      const wrappedKey = take(KEY_BYTES);
      const keyTag = take(TAG_BYTES);
      const dataNonce = take(NONCE_BYTES);
      const dataTag = take(TAG_BYTES);
      const ciphertext = blob.subarray(offset);
      const dataKey = decrypt(wrappingKey, keyNonce, wrappedKey, keyTag, additionalData("key", context));
      try {
        return decrypt(dataKey, dataNonce, ciphertext, dataTag, additionalData("data", context)).toString("utf8");
      } finally {
        dataKey.fill(0);
      }
    },
  };
}
