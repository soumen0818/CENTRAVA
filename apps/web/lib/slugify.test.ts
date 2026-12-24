import { isValidOrganizationSlug } from "@centrava/schemas/organization-slug";
import { describe, expect, it } from "vitest";
import { slugify } from "./slugify.js";

describe("slugify", () => {
  it.each([
    ["Acme Exchange & Co.", "acme-exchange-co"],
    ["  Crédit Été  ", "credit-ete"],
    ["A -- B", "a-b"],
    ["東京", ""],
  ])("%j → %j", (name, slug) => {
    expect(slugify(name)).toBe(slug);
  });

  it("stays valid when a long name is cut at a hyphen", () => {
    const slug = slugify(`${"a".repeat(47)} long name`);
    expect(slug).toBe("a".repeat(47));
    expect(isValidOrganizationSlug(slug)).toBe(true);
  });
});
