// Runs before every page: without a session cookie, go to sign-in and come back afterwards.
// Only a fast first check: the `(app)` layout asks the API whether the session is really valid.
import { type NextRequest, NextResponse } from "next/server";
import { hasSessionCookie, REQUESTED_PATH_HEADER } from "./lib/session-cookie";

export function proxy(request: NextRequest) {
  const { pathname, search } = request.nextUrl;
  if (hasSessionCookie(request.cookies)) {
    // The layout needs the path to return here if the API says the session has expired.
    const headers = new Headers(request.headers);
    headers.set(REQUESTED_PATH_HEADER, `${pathname}${search}`);
    return NextResponse.next({ request: { headers } });
  }
  const signIn = new URL("/sign-in", request.url);
  if (pathname !== "/") signIn.searchParams.set("next", `${pathname}${search}`);
  return NextResponse.redirect(signIn);
}

export const config = {
  // Everything except the API proxy, Next's assets, health checks, the signed-out pages, the dev gallery
  // and files.
  matcher: [
    "/((?!api/|_next/|healthz|sign-in|sign-up|forgot-password|reset-password|dev/|favicon\\.ico|.*\\.[a-z0-9]+$).*)",
  ],
};
