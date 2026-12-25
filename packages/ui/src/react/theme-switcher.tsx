"use client";

import { type LucideIcon, Monitor, Moon, Sun } from "lucide-react";
import { useId, useSyncExternalStore } from "react";
import {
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

const ICONS: Record<ThemePreference, LucideIcon> = { light: Sun, dark: Moon, system: Monitor };

function subscribe(onChange: () => void): () => void {
  // Another tab changed it. ThemeScript applies the theme; this shows the choice.
  const onStorage = (event: StorageEvent) => {
    if (event.key === null || event.key === THEME_STORAGE_KEY) onChange();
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

/** Light / Dark / System, as three icons with names. Keyboard: Tab to the group, arrow keys to choose. */
export function ThemeSwitcher({ className }: ThemeSwitcherProps) {
  const name = useId();
  const preference = useSyncExternalStore<ThemePreference | null>(subscribe, readThemePreference, getServerSnapshot);

  const choose = (next: ThemePreference) => {
    setThemePreference(next);
    window.dispatchEvent(new Event(CHANGE_EVENT));
  };

  return (
    <fieldset className={`inline-flex rounded-control border border-subtle bg-elevated p-0.5 ${className ?? ""}`}>
      <legend className="sr-only">Theme</legend>
      {THEME_PREFERENCES.map((option) => {
        const Icon = ICONS[option];
        return (
          <label
            key={option}
            title={`${LABELS[option]} theme`}
            className="flex size-7 cursor-pointer items-center justify-center rounded-badge text-secondary transition-colors duration-150 ease-standard hover:text-primary has-checked:bg-surface has-checked:text-primary has-checked:shadow-popover has-focus-visible:outline-2 has-focus-visible:outline-offset-2 has-focus-visible:outline-focus"
          >
            <input
              type="radio"
              name={name}
              value={option}
              checked={preference === option}
              onChange={() => choose(option)}
              className="sr-only"
            />
            <Icon aria-hidden="true" strokeWidth={1.75} className="size-4" />
            <span className="sr-only">{LABELS[option]}</span>
          </label>
        );
      })}
    </fieldset>
  );
}
