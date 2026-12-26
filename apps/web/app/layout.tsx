import { StyleNonce, ThemeScript } from "@centrava/ui/react";
import type { Metadata, Viewport } from "next";
import { headers } from "next/headers";
import type { ReactNode } from "react";
import { ThemeSync } from "../components/theme-sync";
import { THEME_CHOICE_PATHS } from "../lib/navigation";
import { NONCE_HEADER } from "../lib/security-headers";
import { geist, geistMono } from "./fonts";
import "./globals.css";

export const metadata: Metadata = {
  title: "Centrava Dashboard",
  description: "Centrava dashboard (operations console).",
};

export const viewport: Viewport = {
  colorScheme: "light dark",
  themeColor: [
    { media: "(prefers-color-scheme: light)", color: "#F5F7F6" },
    { media: "(prefers-color-scheme: dark)", color: "#0A1416" },
  ],
};

export default async function RootLayout({ children }: { children: ReactNode }) {
  // Reading it also makes every page render per request: a page built in advance has no nonce.
  const nonce = (await headers()).get(NONCE_HEADER) ?? undefined;
  return (
    // data-theme is set by ThemeScript before React hydrates, hence suppressHydrationWarning.
    <html lang="en" className={`${geist.variable} ${geistMono.variable}`} suppressHydrationWarning>
      <head>
        <ThemeScript nonce={nonce} choicePaths={THEME_CHOICE_PATHS} />
      </head>
      <body className="min-h-dvh bg-canvas text-primary antialiased">
        <StyleNonce nonce={nonce} />
        <ThemeSync />
        {children}
      </body>
    </html>
  );
}
