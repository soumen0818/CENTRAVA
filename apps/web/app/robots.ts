import type { MetadataRoute } from "next";
import { siteUrl } from "../lib/env";

// Read when asked, not when built: one image serves every deployment.
export const dynamic = "force-dynamic";

/** Search engines may read the website. The dashboard needs a session, so there is nothing for them there. */
export default function robots(): MetadataRoute.Robots {
  const url = siteUrl();
  return {
    rules: { userAgent: "*", allow: "/", disallow: ["/api/", "/dashboard", "/onboarding/", "/invitations/", "/dev/"] },
    ...(url ? { sitemap: `${url}/sitemap.xml` } : {}),
  };
}
