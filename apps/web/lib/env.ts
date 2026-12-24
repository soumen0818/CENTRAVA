// Server-side configuration of the dashboard. The web app holds no secrets (ADR-0015): only where
// the API is. Read at request time, so one Docker image works in every deployment.

const DEV_API_URL = "http://localhost:4000";

/** The API's internal base URL (no trailing slash), e.g. `http://api:4000`. */
export function apiUrl(env: Record<string, string | undefined> = process.env): string {
  const value = env["API_URL"];
  if (value === undefined || value === "") {
    if (env["NODE_ENV"] === "production") throw new Error("API_URL must be set (the API's internal URL)");
    return DEV_API_URL;
  }
  return baseUrl("API_URL", value);
}

/**
 * Where your customers' servers reach the API, shown in the quick start's commands. Null when it is
 * not configured in production: `API_URL` is an internal name there, and must not be shown as public.
 */
export function publicApiUrl(env: Record<string, string | undefined> = process.env): string | null {
  const value = env["API_PUBLIC_URL"];
  if (value) return baseUrl("API_PUBLIC_URL", value);
  return env["NODE_ENV"] === "production" ? null : apiUrl(env);
}

function baseUrl(name: string, value: string): string {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new Error(`${name} must be an http(s) URL`);
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") throw new Error(`${name} must be an http(s) URL`);
  if (url.search !== "" || url.hash !== "") throw new Error(`${name} must not have a query or fragment`);
  return url.href.replace(/\/+$/, "");
}
