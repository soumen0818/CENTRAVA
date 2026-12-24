// Better Auth hook: an organization's slug must be usable in dashboard URLs
// (`@centrava/schemas` isValidOrganizationSlug). The slug cannot be changed later through our API.
import { isValidOrganizationSlug } from "@centrava/schemas";
import { APIError } from "better-auth/api";

export async function checkOrganizationSlug({ organization }: { organization: { slug?: string } }): Promise<void> {
  const slug = organization.slug ?? "";
  if (!isValidOrganizationSlug(slug)) {
    throw APIError.from("BAD_REQUEST", {
      code: "INVALID_ORGANIZATION_SLUG",
      message:
        "The slug must be 2–48 lowercase letters, digits or single hyphens, start and end with a letter or digit, and not be a reserved word such as `api` or `sign-in`.",
    });
  }
}
