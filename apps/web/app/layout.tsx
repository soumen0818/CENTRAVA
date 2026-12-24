import { ThemeScript } from "@centrava/ui/react";
import type { Metadata, Viewport } from "next";
import type { ReactNode } from "react";
import { geistMono, inter } from "./fonts";
import "./globals.css";

export const metadata: Metadata = {
  title: "Centrava Dashboard",
  description: "Centrava dashboard (operations console).",
};

export const viewport: Viewport = {
  colorScheme: "light dark",
  themeColor: [
    { media: "(prefers-color-scheme: light)", color: "#F7F9FC" },
    { media: "(prefers-color-scheme: dark)", color: "#0B1220" },
  ],
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    // data-theme is set by ThemeScript before React hydrates, hence suppressHydrationWarning.
    <html lang="en" className={`${inter.variable} ${geistMono.variable}`} suppressHydrationWarning>
      <head>
        <ThemeScript />
      </head>
      <body className="min-h-dvh bg-canvas text-primary antialiased">{children}</body>
    </html>
  );
}
