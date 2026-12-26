import { fileURLToPath } from "node:url";
import type { NextConfig } from "next";
import { STATIC_SECURITY_HEADERS } from "./lib/security-headers";

const nextConfig: NextConfig = {
  // Self-contained server bundle for small Docker images (infra/docker).
  output: "standalone",
  // Trace files from the monorepo root so workspace packages end up in the standalone bundle.
  outputFileTracingRoot: fileURLToPath(new URL("../..", import.meta.url)),
  poweredByHeader: false,
  reactStrictMode: true,
  // Next's round "N" badge in development sits on top of the page and looks like a part of it.
  devIndicators: false,
  headers: async () => [
    // Not the API proxy (the API sends its own) and not the documentation (its server does).
    { source: "/((?!api/|docs(?:/|$)).*)", headers: [...STATIC_SECURITY_HEADERS] },
  ],
  // Tailwind CSS v4 (design tokens from @centrava/ui/theme.css).
  turbopack: {
    rules: {
      "*.css": { loaders: ["@tailwindcss/turbopack"] },
    },
  },
};

export default nextConfig;
