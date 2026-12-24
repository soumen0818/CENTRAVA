import { describe, expect, it } from "vitest";
import { isValidOrganizationSlug } from "./organization-slug.js";

describe("organization slugs", () => {
  it("accepts URL-safe lowercase names", () => {
    for (const slug of ["acme", "acme-exchange", "a1", "org-a", `acme-${"0".repeat(36)}`]) {
      expect(isValidOrganizationSlug(slug), slug).toBe(true);
    }
  });

  it("refuses anything that needs encoding, looks odd or is too long", () => {
    for (const slug of [
      "",
      "a",
      "Acme",
      "acme exchange",
      "acme/x",
      "-acme",
      "acme-",
      "a--b",
      "ac%20me",
      "é",
      "a".repeat(49),
    ]) {
      expect(isValidOrganizationSlug(slug), slug).toBe(false);
    }
  });

  it("refuses the dashboard's own paths", () => {
    for (const slug of ["api", "sign-in", "dev", "healthz", "settings"])
      expect(isValidOrganizationSlug(slug)).toBe(false);
  });
});
