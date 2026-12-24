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
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new Error("API_URL must be an http(s) URL");
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") throw new Error("API_URL must be an http(s) URL");
  if (url.search !== "" || url.hash !== "") throw new Error("API_URL must not have a query or fragment");
  return url.href.replace(/\/+$/, "");
}
