// A code from an authenticator app works once (RFC 6238 §5.2, ASVS 6.5.1). Better Auth accepts the
// same code again for as long as it is valid (up to 90 seconds with the tolerance for clocks), so
// someone who sees it over a shoulder or through a phishing page could sign in with it as well.
//
// Every successful code creates a session (signing in, and confirming the set-up of 2FA). Just before
// that, the code is claimed in `verifications`: the row's ID is computed from the account and the code,
// so of two requests with the same code, even at the same moment, one is refused.
import { createHmac } from "node:crypto";
import { type AuthDatabase, schema } from "@centrava/db";
import type { BetterAuthPlugin } from "better-auth";
import { APIError } from "better-auth/api";
import { lt, sql } from "drizzle-orm";

/** Longer than any code stays valid: its own 30 seconds and one step before and after. */
const CLAIM_MS = 2 * 60_000;
const VERIFY_TOTP_PATH = "/two-factor/verify-totp";

/** A UUID (version 8: our own scheme) that only this account and code lead to; the code stays secret. */
export function claimId(secret: string, userId: string, code: string): string {
  const digest = createHmac("sha256", secret).update(`totp-claim:${userId}:${code}`).digest().subarray(0, 16);
  digest[6] = ((digest[6] as number) & 0x0f) | 0x80;
  digest[8] = ((digest[8] as number) & 0x3f) | 0x80;
  return digest.toString("hex").replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/, "$1-$2-$3-$4-$5");
}

export function oneTimeCodes(database: AuthDatabase["drizzle"], secret: string) {
  return {
    id: "centrava-one-time-codes",
    init: () => ({
      options: {
        databaseHooks: {
          session: {
            create: {
              before: async (session, ctx) => {
                if (ctx?.path !== VERIFY_TOTP_PATH) return;
                const code = String((ctx.body as { code?: unknown } | undefined)?.code);
                const claimed = await database
                  .insert(schema.verifications)
                  .values({
                    id: claimId(secret, session.userId, code),
                    identifier: "totp-claim",
                    value: "",
                    expiresAt: new Date(Date.now() + CLAIM_MS),
                  })
                  // The same six digits come round again some day: an old claim does not block them.
                  .onConflictDoUpdate({
                    target: schema.verifications.id,
                    set: { expiresAt: sql`excluded.expires_at` },
                    setWhere: lt(schema.verifications.expiresAt, sql`now()`),
                  })
                  .returning({ id: schema.verifications.id });
                if (claimed.length === 0) {
                  throw APIError.from("UNAUTHORIZED", {
                    code: "CODE_ALREADY_USED",
                    message: "This code was already used. Wait for the next one.",
                  });
                }
              },
            },
          },
        },
      },
    }),
  } satisfies BetterAuthPlugin;
}
