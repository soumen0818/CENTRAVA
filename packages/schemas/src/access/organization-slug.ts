// An organization's slug is its name in dashboard URLs (`/acme-exchange/testnet/deposits`). It must
// be URL-safe without encoding and must not take a path the dashboard itself uses.

/** Lowercase letters, digits and inner hyphens; 2–48 characters. */
export const ORGANIZATION_SLUG_PATTERN = /^[a-z0-9][a-z0-9-]{0,46}[a-z0-9]$/;

/** Top-level dashboard paths (and ones kept for later) that no organization may be called. */
export const RESERVED_ORGANIZATION_SLUGS: ReadonlySet<string> = new Set([
  "about",
  "admin",
  "api",
  "app",
  "auth",
  "blog",
  "brand",
  "contact",
  "dashboard",
  "dev",
  "developers",
  "docs",
  "forgot-password",
  "healthz",
  "help",
  "invitations",
  "legal",
  "login",
  "logout",
  "new",
  "onboarding",
  "pricing",
  "privacy",
  "product",
  "reset-password",
  "security",
  "settings",
  "sign-in",
  "sign-out",
  "sign-up",
  "static",
  "status",
  "terms",
  "verify-email",
  "www",
]);

export function isValidOrganizationSlug(slug: string): boolean {
  return ORGANIZATION_SLUG_PATTERN.test(slug) && !slug.includes("--") && !RESERVED_ORGANIZATION_SLUGS.has(slug);
}
