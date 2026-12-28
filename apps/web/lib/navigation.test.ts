import { PERMISSIONS } from "@centrava/schemas";
import { describe, expect, it } from "vitest";
import {
  findNavItem,
  NAV_GROUPS,
  safeNextPath,
  switchEnvironmentPath,
  THEME_CHOICE_PATHS,
  visibleNav,
} from "./navigation.js";

describe("pages with a theme choice", () => {
  it("are the dashboard and the gallery, not the website, sign-in or setup", () => {
    for (const path of ["/acme/testnet/overview", "/acme/mainnet/deposits/dep_1", "/dev/ui"]) {
      expect(THEME_CHOICE_PATHS.test(path)).toBe(true);
    }
    for (const path of ["/", "/product", "/sign-in", "/onboarding/organization", "/dashboard", "/developers"]) {
      expect(THEME_CHOICE_PATHS.test(path)).toBe(false);
    }
  });
});

describe("navigation", () => {
  it("names only real permissions", () => {
    for (const item of NAV_GROUPS.flatMap((g) => g.items)) {
      if (item.permission) expect(PERMISSIONS).toContain(item.permission);
    }
  });

  it("hides what a member may not read, and groups left empty", () => {
    const viewerOfDeposits = visibleNav(new Set(["deposits:read"]));
    const paths = viewerOfDeposits.flatMap((g) => g.items.map((i) => i.path));
    expect(paths).toContain("deposits");
    expect(paths).toContain("overview");
    expect(paths).not.toContain("customers");
    expect(paths).not.toContain("developers/api-keys");
    expect(viewerOfDeposits.every((g) => g.items.length > 0)).toBe(true);
    expect(visibleNav(new Set(PERMISSIONS)).flatMap((g) => g.items)).toHaveLength(
      NAV_GROUPS.flatMap((g) => g.items).length,
    );
  });

  it("knows list pages and their detail pages, nothing else", () => {
    expect(findNavItem("deposits")?.label).toBe("Deposits");
    expect(findNavItem("developers/api-keys")?.label).toBe("API keys");
    expect(findNavItem(`deposits/dep_${"0".repeat(26)}`)?.path).toBe("deposits");
    expect(findNavItem("deposits/whatever")).toBeUndefined();
    expect(findNavItem("settings/audit-log/x")).toBeUndefined();
    expect(findNavItem("admin")).toBeUndefined();
  });

  it("switches environment on the same page; a detail page goes to its list", () => {
    expect(switchEnvironmentPath("/acme/testnet/deposits", "mainnet")).toBe("/acme/mainnet/deposits");
    expect(switchEnvironmentPath(`/acme/testnet/deposits/dep_${"0".repeat(26)}`, "mainnet")).toBe(
      "/acme/mainnet/deposits",
    );
    expect(switchEnvironmentPath("/acme/mainnet/developers/webhooks", "testnet")).toBe(
      "/acme/testnet/developers/webhooks",
    );
    expect(switchEnvironmentPath("/acme/testnet/nonsense", "mainnet")).toBe("/acme/mainnet/overview");
  });

  it("only returns to same-origin paths after sign-in", () => {
    expect(safeNextPath("/acme/testnet/deposits?status=pending")).toBe("/acme/testnet/deposits?status=pending");
    for (const bad of [null, "", "https://evil.test", "//evil.test", "/\\evil.test", "javascript:alert(1)"]) {
      expect(safeNextPath(bad)).toBe("/dashboard");
    }
    // These start like a path, and only become "//evil.test" (another site) when the URL is tidied up.
    for (const bad of ["/.//evil.test", "/a/..//evil.test", "/%2e//evil.test", "/./\\evil.test", "/\t/evil.test"]) {
      expect(safeNextPath(bad)).toBe("/dashboard");
    }
  });
});
