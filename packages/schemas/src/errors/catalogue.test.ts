import { DOMAIN_ERROR_CODES } from "@centrava/core";
import { describe, expect, it } from "vitest";
import { ERROR_CATALOGUE, ERROR_CODES, errorTypeUri, isErrorCode } from "./catalogue.js";
import { renderErrorCatalogueMarkdown } from "./catalogue-markdown.js";

describe("error catalogue", () => {
  it("codes are snake_case and every entry is complete", () => {
    for (const code of ERROR_CODES) {
      expect(code).toMatch(/^[a-z]+(_[a-z]+)*$/);
      const entry = ERROR_CATALOGUE[code];
      expect(entry.title.length).toBeGreaterThan(0);
      expect(entry.description.length).toBeGreaterThan(20);
    }
  });

  it("matches the status table in docs/api/api-guidelines.md §7", () => {
    const expected: Record<number, string[]> = {
      400: ["invalid_request", "validation_failed", "unknown_parameter", "idempotency_key_missing"],
      401: ["unauthenticated", "api_key_revoked", "api_key_expired"],
      403: ["permission_denied", "environment_disabled", "reauthentication_required"],
      404: ["resource_not_found"],
      409: ["conflict", "idempotency_request_in_progress", "external_ref_taken"],
      // IETF Idempotency-Key draft -09: a reused key with a different payload is 422.
      422: [
        "idempotency_key_reused",
        "destination_not_found_on_chain",
        "asset_not_allowed",
        "routing_strategy_unsupported",
      ],
      429: ["rate_limited"],
      500: ["internal_error"],
      503: ["service_unavailable"],
    };
    for (const [status, codes] of Object.entries(expected)) {
      for (const code of codes) {
        expect(isErrorCode(code), code).toBe(true);
        if (isErrorCode(code)) expect(ERROR_CATALOGUE[code].status, code).toBe(Number(status));
      }
    }
  });

  it("covers every domain error code except invariant_violation (a bug, sent as internal_error)", () => {
    for (const code of DOMAIN_ERROR_CODES.filter((c) => c !== "invariant_violation")) {
      expect(isErrorCode(code), code).toBe(true);
    }
    expect(isErrorCode("invariant_violation")).toBe(false);
  });

  it("type URIs point at the code's section of the generated page", () => {
    expect(errorTypeUri("rate_limited")).toMatch(/\/docs\/api\/errors\.md#rate_limited$/);
    const markdown = renderErrorCatalogueMarkdown();
    for (const code of ERROR_CODES) expect(markdown).toContain(`\n## ${code}\n`);
  });

  it("isErrorCode ignores inherited object keys", () => {
    expect(isErrorCode("toString")).toBe(false);
    expect(isErrorCode("__proto__")).toBe(false);
  });
});
