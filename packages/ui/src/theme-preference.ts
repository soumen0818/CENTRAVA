/**
 * Theme preference: `light`, `dark` or `system` (follow the operating system).
 *
 * The preference is kept in localStorage for now; P7-T07 also stores it per user on the server.
 * The resolved theme (`light` or `dark`) is written to `data-theme` on <html>, which switches
 * the CSS variables in theme.css.
 *
 * To avoid a flash of the wrong theme, `themeInitScript` runs as an inline <script> in <head>,
 * before the page paints (see `ThemeScript` in ./react).
 */
import type { ThemeName } from "./tokens.js";

export const THEME_PREFERENCES = ["light", "dark", "system"] as const;
export type ThemePreference = (typeof THEME_PREFERENCES)[number];

export const DEFAULT_THEME_PREFERENCE: ThemePreference = "system";
export const THEME_STORAGE_KEY = "centrava-theme";
export const DARK_SCHEME_QUERY = "(prefers-color-scheme: dark)";

/** Unknown, missing or tampered values fall back to the default. */
export function parseThemePreference(value: unknown): ThemePreference {
  return typeof value === "string" && (THEME_PREFERENCES as readonly string[]).includes(value)
    ? (value as ThemePreference)
    : DEFAULT_THEME_PREFERENCE;
}

export function resolveTheme(preference: ThemePreference, systemPrefersDark: boolean): ThemeName {
  if (preference === "system") return systemPrefersDark ? "dark" : "light";
  return preference;
}

/**
 * Inline script for <head>. Plain ES5 with no dependencies: it runs before React and before
 * the stylesheet paints. Every browser API is guarded (storage can throw in private modes or
 * when disabled); on any failure the CSS default (light) stays.
 */
export const themeInitScript = `(function(){try{var p;try{p=localStorage.getItem(${JSON.stringify(
  THEME_STORAGE_KEY,
)})}catch(e){}if(p!=="light"&&p!=="dark"){p=window.matchMedia&&window.matchMedia(${JSON.stringify(
  DARK_SCHEME_QUERY,
)}).matches?"dark":"light"}var d=document.documentElement;d.setAttribute("data-theme",p);d.style.colorScheme=p}catch(e){}})()`;

/** Minimal browser surface used below; injectable for tests. */
export interface ThemeEnvironment {
  readonly storage: Pick<Storage, "getItem" | "setItem"> | undefined;
  readonly root: { setAttribute(name: string, value: string): void; style: { colorScheme: string } };
  prefersDark(): boolean;
}

function browserEnvironment(): ThemeEnvironment {
  let storage: Storage | undefined;
  try {
    storage = window.localStorage;
  } catch {
    storage = undefined;
  }
  return {
    storage,
    root: document.documentElement,
    prefersDark: () => window.matchMedia?.(DARK_SCHEME_QUERY).matches ?? false,
  };
}

export function readThemePreference(env: ThemeEnvironment = browserEnvironment()): ThemePreference {
  try {
    return parseThemePreference(env.storage?.getItem(THEME_STORAGE_KEY));
  } catch {
    return DEFAULT_THEME_PREFERENCE;
  }
}

/** Applies a preference to <html> and returns the resolved theme. */
export function applyThemePreference(
  preference: ThemePreference,
  env: ThemeEnvironment = browserEnvironment(),
): ThemeName {
  const theme = resolveTheme(preference, env.prefersDark());
  env.root.setAttribute("data-theme", theme);
  env.root.style.colorScheme = theme;
  return theme;
}

/** Saves and applies a preference. Saving can fail (storage disabled); the theme still applies. */
export function setThemePreference(
  preference: ThemePreference,
  env: ThemeEnvironment = browserEnvironment(),
): ThemeName {
  try {
    env.storage?.setItem(THEME_STORAGE_KEY, preference);
  } catch {
    // Not persisted; applies for this page only.
  }
  return applyThemePreference(preference, env);
}
