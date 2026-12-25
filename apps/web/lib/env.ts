// Server-side configuration of the dashboard. The web app holds no secrets (ADR-0015): only where
// the API is. Read at request time, so one Docker image works in every deployment.

import { DOCS_PATH } from "./navigation";

export const REPOSITORY_URL = "https://github.com/soumen0818/CENTRAVA";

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

/** Where the documentation server is, for forwarding `/docs` to it (proxy.ts). Null: there is none. */
export function docsServerUrl(env: Record<string, string | undefined> = process.env): string | null {
  const value = env["DOCS_URL"];
  if (value) return baseUrl("DOCS_URL", value);
  return env["NODE_ENV"] === "production" ? null : "http://localhost:3001";
}

/** A page of the documentation, or the same documents on GitHub where there is no documentation server. */
export function docsUrl(path = "", env: Record<string, string | undefined> = process.env): string {
  return docsServerUrl(env) === null ? `${REPOSITORY_URL}/tree/main/apps/docs/content/docs` : `${DOCS_PATH}${path}`;
}

/** The dashboard's own public address, for links that need a full URL. Null when it is not configured. */
export function siteUrl(env: Record<string, string | undefined> = process.env): string | null {
  const value = env["APP_URL"];
  return value ? baseUrl("APP_URL", value) : null;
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
