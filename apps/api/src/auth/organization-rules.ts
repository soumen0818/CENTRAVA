// Better Auth hook, run before an organization is created. Its slug must be usable in dashboard URLs
// (`@centrava/schemas` isValidOrganizationSlug) and cannot be changed later through our API; its name
// follows the same rules as everywhere else.
import { isValidOrganizationSlug } from "@centrava/schemas";
import { APIError } from "better-auth/api";
import { assertAcceptableName, refuseUnusedFields } from "./name-rules.js";

export async function checkNewOrganization({ organization }: { organization: Record<string, unknown> }): Promise<void> {
  const slug = organization["slug"];
  if (typeof slug !== "string" || !isValidOrganizationSlug(slug)) {
    throw APIError.from("BAD_REQUEST", {
      code: "INVALID_ORGANIZATION_SLUG",
      message:
        "The slug must be 2–48 lowercase letters, digits or single hyphens, start and end with a letter or digit, and not be a reserved word such as `api` or `sign-in`.",
    });
  }
  assertAcceptableName(organization["name"]);
  refuseUnusedFields(organization, ["logo", "metadata"]);
}
