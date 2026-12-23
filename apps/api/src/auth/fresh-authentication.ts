// Sensitive actions need a person, not a key, who signed in recently (security-architecture.md
// §1.1): creating API keys, inviting, changing roles, removing members, changing the 2FA rule. A
// stolen session cookie that is days old cannot do them; the person signs in again (with 2FA when
// it is on) and has 10 minutes.
import { ApiError } from "../http/api-error.js";
import type { Principal, UserActor } from "./principal.js";

/** Sensitive actions need a sign-in this recent. */
export const FRESH_AUTHENTICATION_MS = 10 * 60 * 1000;

/** The signed-in member behind the request; API keys are refused with `what` in the message. */
export function signedInMember(principal: Principal, what: string): UserActor {
  if (principal.actor.type !== "user") {
    throw new ApiError("permission_denied", `${what} from the dashboard, not with an API key.`);
  }
  return principal.actor;
}

/** Throws `reauthentication_required` unless the member signed in within the last 10 minutes. */
export function requireFreshSignIn(member: UserActor, action: string, now = Date.now()): void {
  if (now - member.authenticatedAt.getTime() > FRESH_AUTHENTICATION_MS) {
    throw new ApiError(
      "reauthentication_required",
      `Sign in again to ${action} (sign-ins older than 10 minutes do not count).`,
    );
  }
}
