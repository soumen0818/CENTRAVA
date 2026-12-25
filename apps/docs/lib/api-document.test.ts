import { describe, expect, it } from "vitest";
import { apiDocumentForKeys } from "./api-document";

describe("the API reference", () => {
  const document = apiDocumentForKeys();
  const { paths } = document;
  const operations = Object.values(paths).flatMap((item) => Object.values(item)) as Record<string, unknown>[];

  it("has the operations of an API key, with the permission each needs", () => {
    expect(paths["/v1/customers"]).toHaveProperty("post");
    expect(operations.length).toBeGreaterThan(40);
    for (const operation of operations) {
      expect(operation["description"]).toContain(`Needs the permission \`${operation["x-centrava-permission"]}\``);
      expect(operation["security"]).toEqual([{ apiKey: [] }]);
    }
  });

  it("does not mention the dashboard's request headers", () => {
    expect(JSON.stringify({ paths, parameters: document.components.parameters })).not.toMatch(
      /Centrava-(Environment|Organization)|parameters\/(Environment|Organization)"/,
    );
  });

  it("leaves out what only the dashboard may do", () => {
    for (const path of ["/v1/api-keys", "/v1/members", "/v1/audit-logs", "/healthz"]) {
      expect(paths).not.toHaveProperty([path]);
    }
    expect(paths["/v1/exceptions/{id}"]).not.toHaveProperty("patch");
  });
});
