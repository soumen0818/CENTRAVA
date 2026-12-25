import { fileURLToPath } from "node:url";
import { createMDX } from "fumadocs-mdx/next";
import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // Self-contained server bundle for small Docker images (infra/docker).
  output: "standalone",
  // Trace files from the monorepo root so workspace packages end up in the standalone bundle.
  outputFileTracingRoot: fileURLToPath(new URL("../..", import.meta.url)),
  poweredByHeader: false,
  // Visitors read the documentation at /docs of the website, which forwards to this server (ADR-0022).
  basePath: "/docs",
  // For whoever opens this server directly, and for the container's health check.
  redirects: async () =>
    [
      { source: "/", destination: "/docs" },
      { source: "/healthz", destination: "/docs/healthz" },
    ].map((redirect) => ({ ...redirect, basePath: false as const, permanent: false })),
  reactStrictMode: true,
  // The round "N" badge in development covers the link to GitHub.
  devIndicators: false,
  turbopack: {
    rules: {
      "*.css": { loaders: ["@tailwindcss/turbopack"] },
    },
  },
  headers: async () => [
    {
      source: "/:path*",
      headers: [
        { key: "X-Content-Type-Options", value: "nosniff" },
        { key: "X-Frame-Options", value: "DENY" },
        { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
      ],
    },
  ],
};

// Compiles content/docs (MDX) for lib/source.ts.
export default createMDX({ macro: { include: ["lib/source.ts"] } })(nextConfig);
