import localFont from "next/font/local";

// Self-hosted from npm packages (SIL Open Font License): the browser makes no third-party
// requests and builds need no network access. Variable fonts: one file covers every weight.
// The CSS variables are consumed by @centrava/ui/theme.css (--font-sans, --font-mono).

export const geist = localFont({
  src: "../node_modules/@fontsource-variable/geist/files/geist-latin-wght-normal.woff2",
  weight: "100 900",
  style: "normal",
  display: "swap",
  variable: "--font-geist",
});

export const geistMono = localFont({
  src: "../node_modules/@fontsource-variable/geist-mono/files/geist-mono-latin-wght-normal.woff2",
  weight: "100 900",
  style: "normal",
  display: "swap",
  variable: "--font-geist-mono",
  // Only used for IDs, hashes and code: not worth a preload on every page.
  preload: false,
  adjustFontFallback: false,
});
