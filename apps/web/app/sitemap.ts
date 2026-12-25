import type { MetadataRoute } from "next";
import { siteUrl } from "../lib/env";

export const dynamic = "force-dynamic";

/** The public pages. Empty until the deployment says its own address (APP_URL): a sitemap needs full URLs. */
export default function sitemap(): MetadataRoute.Sitemap {
  const url = siteUrl();
  if (url === null) return [];
  return ["", "/product", "/developers", "/security", "/about", "/terms", "/privacy"].map((path) => ({
    url: `${url}${path}`,
  }));
}
