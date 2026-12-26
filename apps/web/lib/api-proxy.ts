// The dashboard's same-origin proxy to the API (ADR-0015): `/api/v1/...` → `${API_URL}/v1/...`.
// The browser's session cookie stays first-party, so there is no CORS and no third-party cookie.
//
// Only what the API needs crosses: an allow-list of request headers (never `Authorization`: the
// dashboard holds no API keys), the body as a stream, and the response with its `Set-Cookie`.

/** Request headers forwarded to the API. `Origin` matters: the API refuses changes without it. */
const FORWARDED_REQUEST_HEADERS = [
  "accept",
  "accept-language",
  "cache-control",
  "centrava-environment",
  "centrava-organization",
  "content-type",
  "cookie",
  "idempotency-key",
  "if-none-match",
  "origin",
  "user-agent",
  "x-forwarded-for",
  "x-request-id",
] as const;

/** Response headers never copied back: hop-by-hop, or invalid once fetch has decoded the body. */
const DROPPED_RESPONSE_HEADERS = new Set([
  "connection",
  "content-encoding",
  "content-length",
  "keep-alive",
  "proxy-authenticate",
  "proxy-authorization",
  "set-cookie", // re-added one by one below
  "te",
  "trailer",
  "transfer-encoding",
  "upgrade",
]);

const METHODS_WITH_BODY = new Set(["POST", "PUT", "PATCH", "DELETE"]);

/** How long the API may take before the proxy answers 504. */
export const PROXY_TIMEOUT_MS = 30_000;

function problem(status: number, code: string, title: string, detail: string): Response {
  return Response.json(
    { type: "about:blank", title, status, detail, code },
    {
      status,
      headers: {
        "content-type": "application/problem+json",
        "cache-control": "no-store",
        "x-content-type-options": "nosniff",
      },
    },
  );
}

/** Builds the upstream URL, or null for anything outside `/v1/` or with dot segments. */
export function upstreamUrl(apiBase: string, segments: readonly string[], search: string): string | null {
  if (segments[0] !== "v1" || segments.length < 2) return null;
  if (segments.some((s) => s === "" || s === "." || s === "..")) return null;
  return `${apiBase}/${segments.map(encodeURIComponent).join("/")}${search}`;
}

export interface ProxyOptions {
  readonly apiBase: string;
  readonly fetch?: typeof globalThis.fetch;
  readonly timeoutMs?: number;
}

export async function proxyToApi(
  request: Request,
  segments: readonly string[],
  options: ProxyOptions,
): Promise<Response> {
  const target = upstreamUrl(options.apiBase, segments, new URL(request.url).search);
  if (target === null) return problem(404, "resource_not_found", "Not found", "Only /api/v1/… is proxied to the API.");

  const headers = new Headers();
  for (const name of FORWARDED_REQUEST_HEADERS) {
    const value = request.headers.get(name);
    if (value !== null) headers.set(name, value);
  }

  const hasBody = METHODS_WITH_BODY.has(request.method) && request.body !== null;
  const init: RequestInit & { duplex?: "half" } = {
    method: request.method,
    headers,
    redirect: "manual",
    signal: AbortSignal.any([request.signal, AbortSignal.timeout(options.timeoutMs ?? PROXY_TIMEOUT_MS)]),
    ...(hasBody ? { body: request.body, duplex: "half" } : {}),
  };

  let upstream: Response;
  try {
    upstream = await (options.fetch ?? fetch)(target, init);
  } catch (error) {
    if (error instanceof Error && error.name === "TimeoutError") {
      return problem(504, "api_timeout", "API timeout", "The API did not answer in time. Try again.");
    }
    return problem(502, "api_unavailable", "API unavailable", "The dashboard could not reach the API. Try again.");
  }

  const responseHeaders = new Headers();
  upstream.headers.forEach((value, name) => {
    if (!DROPPED_RESPONSE_HEADERS.has(name.toLowerCase())) responseHeaders.set(name, value);
  });
  for (const cookie of upstream.headers.getSetCookie()) responseHeaders.append("set-cookie", cookie);

  return new Response(upstream.body, {
    status: upstream.status,
    statusText: upstream.statusText,
    headers: responseHeaders,
  });
}
