import { describe, expect, it } from "vitest";
import { apiUrl, docsServerUrl, docsUrl, publicApiUrl, siteUrl } from "./env.js";

describe("apiUrl", () => {
  it("uses API_URL without a trailing slash", () => {
    expect(apiUrl({ API_URL: "http://api:4000/" })).toBe("http://api:4000");
    expect(apiUrl({ API_URL: "https://api.example.test" })).toBe("https://api.example.test");
  });

  it("defaults to the local API in development, and is required in production", () => {
    expect(apiUrl({ NODE_ENV: "development" })).toBe("http://localhost:4000");
    expect(() => apiUrl({ NODE_ENV: "production" })).toThrow(/API_URL must be set/);
  });

  it("refuses anything that is not a plain http(s) base URL", () => {
    expect(() => apiUrl({ API_URL: "not a url" })).toThrow();
    expect(() => apiUrl({ API_URL: "ftp://api" })).toThrow();
    expect(() => apiUrl({ API_URL: "http://api:4000/?x=1" })).toThrow();
  });
});

describe("publicApiUrl", () => {
  it("is never guessed from the internal address in production", () => {
    const env = { NODE_ENV: "production", API_URL: "http://api:4000" };
    expect(publicApiUrl(env)).toBeNull();
    expect(publicApiUrl({ ...env, API_PUBLIC_URL: "https://api.example.test/" })).toBe("https://api.example.test");
    expect(publicApiUrl({ NODE_ENV: "development" })).toBe("http://localhost:4000");
  });
});

describe("docsUrl and siteUrl", () => {
  it("point at the configured sites", () => {
    const env = { NODE_ENV: "production", DOCS_URL: "http://docs:3001/" };
    expect(docsServerUrl(env)).toBe("http://docs:3001");
    expect(docsUrl("/quick-start", env)).toBe("/docs/quick-start"); // never the internal address
    expect(siteUrl({ APP_URL: "https://app.example.test/" })).toBe("https://app.example.test");
  });

  it("never send a production visitor to localhost", () => {
    expect(docsUrl("/quick-start", { NODE_ENV: "development" })).toBe("/docs/quick-start");
    expect(docsUrl("/quick-start", { NODE_ENV: "production" })).toMatch(/^https:\/\/github\.com\/.*\/content\/docs$/);
    expect(docsServerUrl({ NODE_ENV: "production" })).toBeNull();
    expect(siteUrl({ NODE_ENV: "production" })).toBeNull();
  });
});
