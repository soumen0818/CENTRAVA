// The API's session cookie (Better Auth, `cookiePrefix: "centrava"`). Over HTTPS Better Auth adds
// the `__Secure-` prefix. The dashboard only checks that one is present: the API decides if it is valid.
export const SESSION_COOKIES = ["centrava.session_token", "__Secure-centrava.session_token"] as const;

/** Set by proxy.ts on every page request: layouts cannot read the URL they render for. */
export const REQUESTED_PATH_HEADER = "x-centrava-requested-path";

export function hasSessionCookie(cookies: { has(name: string): boolean }): boolean {
  return SESSION_COOKIES.some((name) => cookies.has(name));
}
