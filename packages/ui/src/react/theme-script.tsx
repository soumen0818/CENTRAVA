import { themeInitScript, themeInitScriptFor } from "../theme-preference.js";

export interface ThemeScriptProps {
  /** Per-request CSP nonce, when the page sends a nonce-based Content-Security-Policy. */
  readonly nonce?: string | undefined;
  /** The paths where the saved choice counts. Other pages follow the system. Default: every page. */
  readonly choicePaths?: RegExp | undefined;
}

/**
 * Sets `data-theme` on <html> before first paint. Render it inside <head> in the root layout,
 * and put `suppressHydrationWarning` on <html>: the attribute is set before React hydrates.
 */
export function ThemeScript({ nonce, choicePaths }: ThemeScriptProps) {
  const script = choicePaths ? themeInitScriptFor(choicePaths) : themeInitScript;
  // dangerouslySetInnerHTML is safe here: a fixed, constant script with no user input.
  // Browsers hide the nonce from scripts, so React would find a different value when it hydrates.
  return <script nonce={nonce} suppressHydrationWarning dangerouslySetInnerHTML={{ __html: script }} />;
}
