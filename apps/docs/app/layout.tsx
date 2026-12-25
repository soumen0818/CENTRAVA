import { Banner } from "fumadocs-ui/components/banner";
import { RootProvider } from "fumadocs-ui/provider/next";
import type { Metadata, Viewport } from "next";
import type { ReactNode } from "react";
import { geist, geistMono } from "./fonts";
import "./globals.css";

export const metadata: Metadata = {
  title: { default: "Centrava Docs", template: "%s | Centrava Docs" },
  description: "How to attribute Stellar deposits to your customers, keep a ledger and reconcile it with Centrava.",
};

export const viewport: Viewport = {
  colorScheme: "light dark",
  themeColor: [
    { media: "(prefers-color-scheme: light)", color: "#F5F7F6" },
    { media: "(prefers-color-scheme: dark)", color: "#0A1416" },
  ],
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    // The theme script sets the class before React hydrates, hence suppressHydrationWarning.
    <html lang="en" className={`${geist.variable} ${geistMono.variable}`} suppressHydrationWarning>
      <body className="flex min-h-screen flex-col">
        {/* The single-letter theme shortcut is off (WCAG 2.1.4). */}
        <RootProvider theme={{ hotKey: false }} search={{ options: { api: "/docs/api/search" } }}>
          {/* No id, so it cannot be closed: testnet must stay unmistakable. */}
          <Banner role="note" height="2.5rem" className="testnet-band">
            <strong className="me-1.5">Testnet only.</strong> Early development, not audited.
          </Banner>
          {children}
        </RootProvider>
      </body>
    </html>
  );
}
