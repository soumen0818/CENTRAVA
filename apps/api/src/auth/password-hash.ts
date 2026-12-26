// How passwords are stored (ASVS 11.4.2). Better Auth's default is scrypt with N=2^14, r=16, p=1:
// about a third of the work OWASP recommends. Ours is one of OWASP's recommended settings, N=2^15,
// r=8, p=3: 32 MB and about 0.2 s per try, run outside the main thread. The settings are stored with
// each hash, so they can be raised later without locking anybody out.
import { randomBytes, scrypt, timingSafeEqual } from "node:crypto";
import { verifyPassword as verifyBetterAuthHash } from "better-auth/crypto";

const COST = { N: 2 ** 15, r: 8, p: 3 } as const;
const KEY_BYTES = 32;
const FORMAT = /^scrypt\$(\d{1,7})\$(\d{1,2})\$(\d{1,2})\$([A-Za-z0-9_-]{22})\$([A-Za-z0-9_-]{43})$/;

function derive(password: string, salt: Buffer, cost: { N: number; r: number; p: number }): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    // NFKC: the same characters typed on another keyboard or system give the same bytes.
    scrypt(password.normalize("NFKC"), salt, KEY_BYTES, { ...cost, maxmem: 256 * cost.N * cost.r }, (error, key) =>
      error === null ? resolve(key) : reject(error),
    );
  });
}

export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16);
  const key = await derive(password, salt, COST);
  return ["scrypt", COST.N, COST.r, COST.p, salt.toString("base64url"), key.toString("base64url")].join("$");
}

export async function verifyPassword({ hash, password }: { hash: string; password: string }): Promise<boolean> {
  const match = FORMAT.exec(hash);
  // Accounts from before this setting; their hash is replaced at the next password change.
  if (match === null) return verifyBetterAuthHash({ hash, password });
  const [, N, r, p, salt = "", key = ""] = match;
  const derived = await derive(password, Buffer.from(salt, "base64url"), { N: Number(N), r: Number(r), p: Number(p) });
  return timingSafeEqual(derived, Buffer.from(key, "base64url"));
}
