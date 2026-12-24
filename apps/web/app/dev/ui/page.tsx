import type { Metadata } from "next";
import { notFound } from "next/navigation";

export const metadata: Metadata = {
  title: "UI gallery (development only)",
  robots: { index: false, follow: false },
};

/**
 * Component gallery for development (P7-T02). Production builds answer 404, and the gallery
 * code is not even bundled: NODE_ENV is inlined at build time, so the import below sits in a
 * branch the bundler removes.
 */
export default async function DevUiPage() {
  if (process.env.NODE_ENV === "development") {
    const { Gallery } = await import("./gallery");
    return <Gallery />;
  }
  notFound();
}
