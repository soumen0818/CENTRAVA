// Runs before every page: it sets the Content-Security-Policy, and without a session cookie sends
// visitors of the dashboard to sign-in and back afterwards. That is only a fast first check: the
// `(app)` layout asks the API whether the session is really valid.
import { type NextRequest, NextResponse } from "next/server";
import { docsServerUrl } from "./lib/env";
import { DASHBOARD_PATH, DOCS_PATH } from "./lib/navigation";
import { contentSecurityPolicy, NONCE_HEADER, newNonce, POLICY_HEADER } from "./lib/security-headers";
import { hasSessionCookie, REQUESTED_PATH_HEADER } from "./lib/session-cookie";

/**
 * The website, the signed-out pages, health checks, the dev gallery and files. Whole names only: an
 * organization called `about-us` is still guarded.
 */
const OPEN_PATHS =
  /^\/(?:$|(?:product|developers|security|about|privacy|terms|sign-in|sign-up|forgot-password|reset-password|healthz)(?:\/|$)|dev\/|.*\.[a-z0-9]+$)/;

export function needsSession(pathname: string): boolean {
  return !OPEN_PATHS.test(pathname);
}

export function proxy(request: NextRequest) {
  const { pathname, search } = request.nextUrl;
  if (pathname === DOCS_PATH || pathname.startsWith(`${DOCS_PATH}/`)) return documentation(request);
  if (!needsSession(pathname) || hasSessionCookie(request.cookies)) return page(request);
  const signIn = new URL("/sign-in", request.url);
  if (pathname !== DASHBOARD_PATH) signIn.searchParams.set("next", `${pathname}${search}`);
  return NextResponse.redirect(signIn);
}

function page(request: NextRequest): NextResponse {
  const { pathname, search } = request.nextUrl;
  const nonce = newNonce();
  const policy = contentSecurityPolicy(nonce, process.env.NODE_ENV === "development");
  const headers = new Headers(request.headers);
  // The layout needs the path to return here if the API says the session has expired.
  headers.set(REQUESTED_PATH_HEADER, `${pathname}${search}`);
  // Next puts the nonce on its scripts when it finds it in the request's policy.
  headers.set(NONCE_HEADER, nonce);
  headers.set(POLICY_HEADER, policy);
  const response = NextResponse.next({ request: { headers } });
  response.headers.set(POLICY_HEADER, policy);
  return response;
}

/** Answered by the documentation server (ADR-0022), which never sees who is signed in. */
function documentation(request: NextRequest): NextResponse {
  const server = docsServerUrl();
  if (server === null) return NextResponse.next(); // no such page: 404
  const headers = new Headers(request.headers);
  headers.delete("cookie");
  headers.delete("authorization");
  const { pathname, search } = request.nextUrl;
  return NextResponse.rewrite(new URL(`${pathname}${search}`, server), { request: { headers } });
}

export const config = {
  // Every page. The API proxy sends the API's own policy, and Next's assets are not pages.
  matcher: ["/((?!api/|_next/).*)"],
};
