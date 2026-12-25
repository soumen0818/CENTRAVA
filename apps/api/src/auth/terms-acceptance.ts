// Nobody gets an account without accepting the terms (ADR-0023). Checked before anything else about a
// sign-up, so the answer is the same whether or not the address already has an account. The version and
// the time are stored with the account; the database role cannot change them afterwards (migration 0038).
import { ACCEPTED_TERMS_FIELD, LEGAL_VERSION } from "@centrava/schemas";
import type { BetterAuthPlugin } from "better-auth";
import { APIError, createAuthMiddleware } from "better-auth/api";

export const TERMS_NOT_ACCEPTED = "TERMS_NOT_ACCEPTED";

/**
 * For Better Auth's `user.additionalFields`. Never taken from a request, never sent in an answer. They
 * must be in the main options: declared by the plugin's `init`, the adapter would drop them silently.
 */
export const TERMS_FIELDS = {
  termsVersion: { type: "string", required: false, input: false, returned: false },
  termsAcceptedAt: { type: "date", required: false, input: false, returned: false },
} as const;

export function termsAcceptance() {
  return {
    id: "centrava-terms-acceptance",
    hooks: {
      before: [
        {
          matcher: (context) => context.path === "/sign-up/email",
          handler: createAuthMiddleware(async (ctx) => {
            const accepted = (ctx.body as Record<string, unknown> | undefined)?.[ACCEPTED_TERMS_FIELD];
            if (accepted === LEGAL_VERSION) return;
            throw APIError.from("BAD_REQUEST", {
              code: TERMS_NOT_ACCEPTED,
              message: `Accept the Terms of Service and the Privacy Policy, version ${LEGAL_VERSION}, to create an account.`,
            });
          }),
        },
      ],
    },
    init: () => ({
      options: {
        databaseHooks: {
          user: {
            create: {
              before: async (user) => ({
                data: { ...user, termsVersion: LEGAL_VERSION, termsAcceptedAt: new Date() },
              }),
            },
          },
        },
      },
    }),
  } satisfies BetterAuthPlugin;
}
