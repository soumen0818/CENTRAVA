"use client";

import { applyThemePreference, readThemePreference } from "@centrava/ui";
import { usePathname } from "next/navigation";
import { useLayoutEffect } from "react";
import { THEME_CHOICE_PATHS } from "../lib/navigation";

/** ThemeScript decides on a full page load; this does the same when a link changes the page without one. */
export function ThemeSync() {
  const pathname = usePathname();
  useLayoutEffect(() => {
    applyThemePreference(THEME_CHOICE_PATHS.test(pathname) ? readThemePreference() : "system");
  }, [pathname]);
  return null;
}
