// The Better Auth endpoints the API serves. Everything else under /v1/auth answers 404, including
// endpoints a future Better Auth version adds: each one is enabled here deliberately, by the task
// that brings its rules (verification log V59 lists them all).
//
// Not enabled: member and invitation management and organization settings, which our own API
// serves with our role rules and audit entries (`/v1/members`, `/v1/invitations`, `PATCH
// /v1/organization`, P5-T12); email change, account deletion, social sign-in, email OTP (we use
// TOTP), and Better Auth's own permission check (ours is P5-T03).
export const AUTH_ENDPOINTS: readonly { method: "GET" | "POST"; path: string | RegExp }[] = [
  // Health of the auth handler itself.
  { method: "GET", path: "/ok" },
  // Account: sign-up, verification, sign-in and out, password.
  { method: "POST", path: "/sign-up/email" },
  { method: "GET", path: "/verify-email" },
  { method: "POST", path: "/send-verification-email" },
  { method: "POST", path: "/sign-in/email" },
  { method: "POST", path: "/sign-out" },
  { method: "POST", path: "/request-password-reset" },
  { method: "GET", path: /^\/reset-password\/[A-Za-z0-9_-]{1,128}$/ },
  { method: "POST", path: "/reset-password" },
  { method: "POST", path: "/change-password" },
  { method: "POST", path: "/update-user" },
  // Sessions: read, list and revoke.
  { method: "GET", path: "/get-session" },
  { method: "GET", path: "/list-sessions" },
  { method: "POST", path: "/revoke-session" },
  { method: "POST", path: "/revoke-sessions" },
  { method: "POST", path: "/revoke-other-sessions" },
  // TOTP two-factor authentication with backup codes.
  { method: "POST", path: "/two-factor/enable" },
  { method: "POST", path: "/two-factor/disable" },
  { method: "POST", path: "/two-factor/get-totp-uri" },
  { method: "POST", path: "/two-factor/verify-totp" },
  { method: "POST", path: "/two-factor/verify-backup-code" },
  { method: "POST", path: "/two-factor/generate-backup-codes" },
  // Organizations: create one, choose the active one, read your own.
  { method: "POST", path: "/organization/create" },
  { method: "POST", path: "/organization/check-slug" },
  { method: "POST", path: "/organization/set-active" },
  { method: "GET", path: "/organization/list" },
  { method: "GET", path: "/organization/get-full-organization" },
  { method: "GET", path: "/organization/get-active-member" },
  { method: "GET", path: "/organization/get-active-member-role" },
  // Invitations, from the invitee's side (P5-T12): signed in with the invited address, see your
  // invitations, read one, accept it (with our inviter check, invitation-hooks.ts) or decline it.
  { method: "GET", path: "/organization/list-user-invitations" },
  { method: "GET", path: "/organization/get-invitation" },
  { method: "POST", path: "/organization/accept-invitation" },
  { method: "POST", path: "/organization/reject-invitation" },
];

/** `path` is relative to /v1/auth, e.g. `/sign-in/email`. */
export function isAllowedAuthEndpoint(method: string, path: string): boolean {
  return AUTH_ENDPOINTS.some(
    (endpoint) =>
      endpoint.method === method &&
      (typeof endpoint.path === "string" ? endpoint.path === path : endpoint.path.test(path)),
  );
}
