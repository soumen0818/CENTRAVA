// Names of people and organizations appear on every page, in emails (an organization's in the subject)
// and in the audit log. Better Auth accepts any text of any length for them, and a picture address and
// free data that nothing here shows. Our own API already has these rules (PATCH /v1/organization).
import type { BetterAuthPlugin } from "better-auth";
import { APIError, createAuthMiddleware } from "better-auth/api";

export const MAX_NAME_LENGTH = 100;

export function isAcceptableName(value: unknown): boolean {
  return (
    typeof value === "string" &&
    value.trim() !== "" &&
    value.length <= MAX_NAME_LENGTH &&
    value.isWellFormed() &&
    // No line breaks or other control characters, and none that reverse the text around them.
    !/[\p{Cc}\u2028\u2029\u202a-\u202e\u2066-\u2069]/u.test(value)
  );
}

export function assertAcceptableName(value: unknown): void {
  if (isAcceptableName(value)) return;
  throw APIError.from("BAD_REQUEST", {
    code: "INVALID_NAME",
    message: `A name is 1 to ${MAX_NAME_LENGTH} characters on one line.`,
  });
}

export function refuseUnusedFields(body: Record<string, unknown>, names: readonly string[]): void {
  const used = names.find((name) => body[name] !== undefined && body[name] !== null);
  if (used === undefined) return;
  throw APIError.from("BAD_REQUEST", { code: "FIELD_NOT_SUPPORTED", message: `\`${used}\` is not supported.` });
}

/** For people. Organizations are checked in `beforeCreateOrganization`. */
export function personNameRules() {
  return {
    id: "centrava-name-rules",
    hooks: {
      before: [
        {
          matcher: (context) => context.path === "/sign-up/email" || context.path === "/update-user",
          handler: createAuthMiddleware(async (ctx) => {
            const body = (ctx.body ?? {}) as Record<string, unknown>;
            if (ctx.path === "/sign-up/email" || body["name"] !== undefined) assertAcceptableName(body["name"]);
            refuseUnusedFields(body, ["image"]);
          }),
        },
      ],
    },
  } satisfies BetterAuthPlugin;
}
