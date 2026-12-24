import { themeInitScript } from "../theme-preference.js";

export interface ThemeScriptProps {
  /** Per-request CSP nonce, when the page sends a nonce-based Content-Security-Policy. */
  readonly nonce?: string | undefined;
}

/**
 * Sets `data-theme` on <html> before first paint. Render it inside <head> in the root layout,
 * and put `suppressHydrationWarning` on <html>: the attribute is set before React hydrates.
 */
export function ThemeScript({ nonce }: ThemeScriptProps) {
  // dangerouslySetInnerHTML is safe here: a fixed, constant script with no user input.
  return <script nonce={nonce} dangerouslySetInnerHTML={{ __html: themeInitScript }} />;
}
