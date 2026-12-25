import type { Metadata } from "next";
import { cookies } from "next/headers";
import type { ReactNode } from "react";
import { EnvironmentBanner } from "../../components/shell/environment-banner";
import { SiteFooter } from "../../components/site/site-footer";
import { SiteHeader } from "../../components/site/site-header";
import { docsUrl, siteUrl } from "../../lib/env";
import { hasSessionCookie } from "../../lib/session-cookie";

export function generateMetadata(): Metadata {
  const url = siteUrl();
  return {
    // Shared links need a full address for the preview picture.
    ...(url ? { metadataBase: new URL(url) } : {}),
    title: { template: "%s · Centrava", default: "Centrava: know whose deposit it is" },
    openGraph: { type: "website", siteName: "Centrava" },
    twitter: { card: "summary_large_image" },
  };
}

/** The public website: open to everyone, always in the system's theme. */
export default async function SiteLayout({ children }: { children: ReactNode }) {
  return (
    <div className="flex min-h-dvh flex-col">
      <a
        href="#main"
        className="sr-only focus:not-sr-only focus:fixed focus:top-2 focus:left-2 focus:z-[60] focus:rounded-control focus:bg-surface focus:px-3 focus:py-2 focus:shadow-popover"
      >
        Skip to content
      </a>
      <EnvironmentBanner environment="testnet" />
      <SiteHeader signedIn={hasSessionCookie(await cookies())} docsHref={docsUrl()} />
      <main id="main" tabIndex={-1} className="flex-1 outline-none">
        {children}
      </main>
      <SiteFooter />
    </div>
  );
}
