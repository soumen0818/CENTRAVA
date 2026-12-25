import { runInNewContext } from "node:vm";
import { describe, expect, it } from "vitest";
import {
  applyThemePreference,
  parseThemePreference,
  readThemePreference,
  resolveTheme,
  setThemePreference,
  THEME_STORAGE_KEY,
  type ThemeEnvironment,
  themeInitScript,
  themeInitScriptFor,
} from "./theme-preference.js";

function fakeEnv(options: { stored?: string | null; dark?: boolean; storage?: "ok" | "throws" | "missing" }) {
  const attributes: Record<string, string> = {};
  const saved = new Map<string, string>();
  if (options.stored != null) saved.set(THEME_STORAGE_KEY, options.stored);
  const throwing = () => {
    throw new Error("SecurityError");
  };
  const env: ThemeEnvironment = {
    storage:
      options.storage === "missing"
        ? undefined
        : options.storage === "throws"
          ? { getItem: throwing, setItem: throwing }
          : { getItem: (k) => saved.get(k) ?? null, setItem: (k, v) => void saved.set(k, v) },
    root: {
      setAttribute: (n, v) => {
        attributes[n] = v;
      },
      style: { colorScheme: "" },
    },
    prefersDark: () => options.dark ?? false,
  };
  return { env, attributes, saved };
}

describe("parseThemePreference / resolveTheme", () => {
  it("accepts only known preferences", () => {
    expect(parseThemePreference("dark")).toBe("dark");
    expect(parseThemePreference("light")).toBe("light");
    expect(parseThemePreference("system")).toBe("system");
    for (const bad of [null, undefined, "", "DARK", "blue", 1, {}]) {
      expect(parseThemePreference(bad)).toBe("system");
    }
  });

  it("resolves system from the OS setting", () => {
    expect(resolveTheme("system", true)).toBe("dark");
    expect(resolveTheme("system", false)).toBe("light");
    expect(resolveTheme("light", true)).toBe("light");
    expect(resolveTheme("dark", false)).toBe("dark");
  });
});

describe("apply / set / read", () => {
  it("writes data-theme and color-scheme", () => {
    const { env, attributes } = fakeEnv({ dark: true });
    expect(applyThemePreference("system", env)).toBe("dark");
    expect(attributes["data-theme"]).toBe("dark");
    expect(env.root.style.colorScheme).toBe("dark");
  });

  it("persists the choice and reads it back", () => {
    const { env, saved } = fakeEnv({});
    expect(readThemePreference(env)).toBe("system");
    setThemePreference("dark", env);
    expect(saved.get(THEME_STORAGE_KEY)).toBe("dark");
    expect(readThemePreference(env)).toBe("dark");
  });

  it("still applies the theme when storage is unavailable", () => {
    for (const storage of ["throws", "missing"] as const) {
      const { env, attributes } = fakeEnv({ storage });
      expect(readThemePreference(env)).toBe("system");
      expect(setThemePreference("dark", env)).toBe("dark");
      expect(attributes["data-theme"]).toBe("dark");
    }
  });
});

describe("themeInitScript (runs before first paint)", () => {
  function run(
    options: { stored?: string | null; dark?: boolean; storageThrows?: boolean; noMatchMedia?: boolean },
    script = themeInitScript,
    pathname = "/",
  ) {
    const attributes: Record<string, string> = {};
    const documentElement = {
      setAttribute: (n: string, v: string) => {
        attributes[n] = v;
      },
      style: { colorScheme: "" },
    };
    const localStorage = {
      getItem: (key: string) => {
        if (options.storageThrows) throw new Error("SecurityError");
        return key === THEME_STORAGE_KEY ? (options.stored ?? null) : null;
      },
    };
    const listeners: Record<string, () => void> = {};
    const addEventListener = (name: string, listener: () => void) => {
      listeners[name] = listener;
    };
    const system = { matches: !!options.dark, addEventListener };
    const window = options.noMatchMedia ? { addEventListener } : { addEventListener, matchMedia: () => system };
    runInNewContext(script, { window, document: { documentElement }, localStorage, location: { pathname } });
    const now = () => ({ theme: attributes["data-theme"], colorScheme: documentElement.style.colorScheme });
    return { ...now(), now, system, listeners };
  }

  it("uses the stored choice", () => {
    expect(run({ stored: "dark" })).toMatchObject({ theme: "dark", colorScheme: "dark" });
    expect(run({ stored: "light", dark: true })).toMatchObject({ theme: "light", colorScheme: "light" });
  });

  it("follows the OS for system, missing or tampered values", () => {
    expect(run({ stored: "system", dark: true }).theme).toBe("dark");
    expect(run({ stored: null, dark: true }).theme).toBe("dark");
    expect(run({ stored: "</script><script>alert(1)", dark: false }).theme).toBe("light");
  });

  it("keeps following the OS and other tabs on every page", () => {
    const options: { stored: string | null; dark: boolean } = { stored: null, dark: false };
    const page = run(options);
    page.system.matches = true;
    page.listeners["change"]?.();
    expect(page.now()).toEqual({ theme: "dark", colorScheme: "dark" });
    options.stored = "light"; // chosen in another tab
    page.listeners["storage"]?.();
    expect(page.now().theme).toBe("light");
    page.listeners["change"]?.();
    expect(page.now().theme).toBe("light");
  });

  it("uses the stored choice only on the pages that offer one", () => {
    const script = themeInitScriptFor(/^\/app(\/|$)/);
    expect(run({ stored: "dark" }, script, "/app/deposits").theme).toBe("dark");
    expect(run({ stored: "dark" }, script, "/sign-in").theme).toBe("light");
    expect(run({ stored: "light", dark: true }, script, "/").theme).toBe("dark");
    expect(run({ storageThrows: true, dark: true }, script, "/app").theme).toBe("dark");
  });

  it("never throws, even without storage or matchMedia", () => {
    expect(run({ storageThrows: true, dark: true }).theme).toBe("dark");
    expect(run({ noMatchMedia: true }).theme).toBe("light");
  });

  it("is a small, self-contained ES5 snippet", () => {
    expect(themeInitScript.length).toBeLessThan(600);
    expect(themeInitScript).not.toMatch(/=>|\blet\b|\bconst\b|`/);
    expect(themeInitScript).not.toContain("</script");
  });
});
