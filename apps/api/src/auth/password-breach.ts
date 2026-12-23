// Breached-password check (security-architecture.md §1.1; NIST SP 800-63B §3.1.1.2: refuse passwords
// known from breaches). Uses the Have I Been Pwned "range" API with k-anonymity: only the first five
// characters of the password's SHA-1 hash leave the server, never the password or the full hash.
// HIBP answers with every hash suffix that starts with those five characters (padded with fake
// entries so the response size reveals nothing), and the match happens here.
//
// Better Auth ships a similar plugin, but it waits without a timeout and refuses every sign-up while
// HIBP is unreachable. Ours waits at most 3 seconds and then lets the password through with a
// warning in the log: the other password rules (12+ characters, rate limits, 2FA) still apply,
// and a third-party outage must not lock people out.
import { createHash } from "node:crypto";
import { tryGetCurrentAuthEndpointContext } from "@better-auth/core/context";
import { Logger } from "@nestjs/common";
import type { BetterAuthPlugin } from "better-auth";
import { APIError } from "better-auth/api";

export type BreachCheckResult = "breached" | "not_found" | "unknown";

export interface PasswordBreachChecker {
  check(password: string): Promise<BreachCheckResult>;
}

export const HIBP_RANGE_URL = "https://api.pwnedpasswords.com/range/";
const TIMEOUT_MS = 3000;

/** Count for `suffix` in a range response (`SUFFIX:COUNT` lines; padding lines have count 0). */
export function breachCount(body: string, suffix: string): number {
  const wanted = `${suffix.toUpperCase()}:`;
  for (const line of body.split(/\r?\n/)) {
    if (!line.toUpperCase().startsWith(wanted)) continue;
    const count = Number(line.slice(wanted.length).trim());
    if (!Number.isSafeInteger(count) || count < 0) throw new Error("malformed HIBP range response");
    return count;
  }
  return 0;
}

export class HibpPasswordChecker implements PasswordBreachChecker {
  private readonly logger = new Logger("PasswordBreachCheck");

  constructor(
    private readonly fetchFn: typeof fetch = fetch,
    private readonly timeoutMs = TIMEOUT_MS,
  ) {}

  async check(password: string): Promise<BreachCheckResult> {
    const sha1 = createHash("sha1").update(password, "utf8").digest("hex").toUpperCase();
    const prefix = sha1.slice(0, 5);
    try {
      const response = await this.fetchFn(`${HIBP_RANGE_URL}${prefix}`, {
        // A generic client name: nothing about the deployment or its users.
        headers: { "Add-Padding": "true", "User-Agent": "centrava-password-check" },
        signal: AbortSignal.timeout(this.timeoutMs),
      });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      return breachCount(await response.text(), sha1.slice(5)) > 0 ? "breached" : "not_found";
    } catch (error) {
      // Never the password or its hash in the log.
      this.logger.warn(
        `Breached-password check unavailable, password accepted without it: ${error instanceof Error ? error.message : "unknown error"}`,
      );
      return "unknown";
    }
  }
}

/** Only where a password is chosen. Better Auth also hashes during sign-in (for unknown emails, to
 * hide which accounts exist by timing); checking there would reveal it again. */
export const PASSWORD_SETTING_PATHS = ["/sign-up/email", "/change-password", "/reset-password"] as const;

export const PASSWORD_COMPROMISED = "PASSWORD_COMPROMISED";

/** Better Auth plugin: runs the check just before a new password is hashed on those paths. */
export function passwordBreachCheck(checker: PasswordBreachChecker) {
  return {
    id: "centrava-password-breach-check",
    init(ctx) {
      const hash = ctx.password.hash;
      return {
        context: {
          password: {
            ...ctx.password,
            async hash(password: string) {
              const path = tryGetCurrentAuthEndpointContext()?.path;
              if (path !== undefined && (PASSWORD_SETTING_PATHS as readonly string[]).includes(path)) {
                if ((await checker.check(password)) === "breached") {
                  throw APIError.from("BAD_REQUEST", {
                    code: PASSWORD_COMPROMISED,
                    message:
                      "This password has appeared in a data breach (haveibeenpwned.com) and could be guessed. Choose a different one.",
                  });
                }
              }
              return hash(password);
            },
          },
        },
      };
    },
  } satisfies BetterAuthPlugin;
}
