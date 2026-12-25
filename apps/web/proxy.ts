// Runs before every page: without a session cookie, go to sign-in and come back afterwards.
// Only a fast first check: the `(app)` layout asks the API whether the session is really valid.
import { type NextRequest, NextResponse } from "next/server";
import { docsServerUrl } from "./lib/env";
import { DASHBOARD_PATH, DOCS_PATH } from "./lib/navigation";
import { hasSessionCookie, REQUESTED_PATH_HEADER } from "./lib/session-cookie";

export function proxy(request: NextRequest) {
  const { pathname, search } = request.nextUrl;
  if (pathname === DOCS_PATH || pathname.startsWith(`${DOCS_PATH}/`)) return documentation(request);
  if (hasSessionCookie(request.cookies)) {
    // The layout needs the path to return here if the API says the session has expired.
    const headers = new Headers(request.headers);
    headers.set(REQUESTED_PATH_HEADER, `${pathname}${search}`);
    return NextResponse.next({ request: { headers } });
  }
  const signIn = new URL("/sign-in", request.url);
  if (pathname !== DASHBOARD_PATH) signIn.searchParams.set("next", `${pathname}${search}`);
  return NextResponse.redirect(signIn);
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
  // Everything except the API proxy, Next's assets, health checks, the website, the signed-out pages, the
  // dev gallery and files. Whole names only: an organization called `about-us` is still guarded.
  matcher: [
    "/docs/:path*",
    "/((?!$|(?:product|developers|security|about|privacy|terms|docs|sign-in|sign-up|forgot-password|reset-password|healthz)(?:/|$)|api/|_next/|dev/|favicon\\.ico|.*\\.[a-z0-9]+$).*)",
  ],
};
