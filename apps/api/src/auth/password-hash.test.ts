import { hashPassword as betterAuthHash } from "better-auth/crypto";
import { expect, it } from "vitest";
import { hashPassword, verifyPassword } from "./password-hash.js";

const PASSWORD = "correct horse battery staple";

it("stores a salted hash with OWASP's settings, and recognises only the right password", async () => {
  const [hash, again] = await Promise.all([hashPassword(PASSWORD), hashPassword(PASSWORD)]);
  expect(hash).toMatch(/^scrypt\$32768\$8\$3\$/);
  expect(again).not.toBe(hash);
  expect(await verifyPassword({ hash, password: PASSWORD })).toBe(true);
  expect(await verifyPassword({ hash, password: `${PASSWORD} ` })).toBe(false);
});

it("still accepts the hashes Better Auth made before", async () => {
  const hash = await betterAuthHash(PASSWORD);
  expect(await verifyPassword({ hash, password: PASSWORD })).toBe(true);
  expect(await verifyPassword({ hash, password: "something else entirely" })).toBe(false);
});
