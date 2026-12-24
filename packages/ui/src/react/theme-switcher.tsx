"use client";

import { useEffect, useId, useSyncExternalStore } from "react";
import {
  applyThemePreference,
  DARK_SCHEME_QUERY,
  readThemePreference,
  setThemePreference,
  THEME_PREFERENCES,
  THEME_STORAGE_KEY,
  type ThemePreference,
} from "../theme-preference.js";

const CHANGE_EVENT = "centrava:theme-preference";

const LABELS: Record<ThemePreference, string> = {
  light: "Light",
  dark: "Dark",
  system: "System",
};

function subscribe(onChange: () => void): () => void {
  const onStorage = (event: StorageEvent) => {
    if (event.key === null || event.key === THEME_STORAGE_KEY) {
      // Another tab changed it: apply here too.
      applyThemePreference(readThemePreference());
      onChange();
    }
  };
  window.addEventListener("storage", onStorage);
  window.addEventListener(CHANGE_EVENT, onChange);
  return () => {
    window.removeEventListener("storage", onStorage);
    window.removeEventListener(CHANGE_EVENT, onChange);
  };
}

// The server cannot know the stored preference: render with nothing selected, then hydrate.
const getServerSnapshot = (): ThemePreference | null => null;

export interface ThemeSwitcherProps {
  readonly className?: string;
}

/** Light / Dark / System segmented control. Keyboard: Tab to the group, arrow keys to choose. */
export function ThemeSwitcher({ className }: ThemeSwitcherProps) {
  const name = useId();
  const preference = useSyncExternalStore<ThemePreference | null>(subscribe, readThemePreference, getServerSnapshot);

  // While following the system, react to OS theme changes.
  useEffect(() => {
    if (preference !== "system") return;
    const query = window.matchMedia?.(DARK_SCHEME_QUERY);
    if (!query) return;
    const onChange = () => applyThemePreference("system");
    query.addEventListener("change", onChange);
    return () => query.removeEventListener("change", onChange);
  }, [preference]);

  const choose = (next: ThemePreference) => {
    setThemePreference(next);
    window.dispatchEvent(new Event(CHANGE_EVENT));
  };

  return (
    <fieldset
      className={`inline-flex gap-0.5 rounded-control border border-subtle bg-elevated p-0.5 ${className ?? ""}`}
    >
      <legend className="sr-only">Theme</legend>
      {THEME_PREFERENCES.map((option) => (
        <label
          key={option}
          className="cursor-pointer rounded-badge px-3 py-1 text-caption text-secondary transition-colors duration-150 ease-standard hover:text-primary has-checked:bg-surface has-checked:text-primary has-checked:shadow-popover has-focus-visible:outline-2 has-focus-visible:outline-offset-2 has-focus-visible:outline-focus"
        >
          <input
            type="radio"
            name={name}
            value={option}
            checked={preference === option}
            onChange={() => choose(option)}
            className="sr-only"
          />
          {LABELS[option]}
        </label>
      ))}
    </fieldset>
  );
}
