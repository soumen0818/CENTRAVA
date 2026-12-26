import { fileURLToPath } from "node:url";
import { createMDX } from "fumadocs-mdx/next";
import type { NextConfig } from "next";

// These pages are built in advance, so their inline scripts cannot carry a nonce per request. All
// content is ours (MDX in this repository, no input from visitors); nothing loads from elsewhere.
const contentSecurityPolicy = [
  "default-src 'self'",
  `script-src 'self' 'unsafe-inline'${process.env.NODE_ENV === "development" ? " 'unsafe-eval'" : ""}`,
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data:",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'self'",
  "frame-ancestors 'none'",
].join("; ");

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
        { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=(), payment=(), usb=()" },
        { key: "Cross-Origin-Opener-Policy", value: "same-origin" },
        { key: "Strict-Transport-Security", value: "max-age=31536000; includeSubDomains" },
        { key: "Content-Security-Policy", value: contentSecurityPolicy },
      ],
    },
  ],
};

// Compiles content/docs (MDX) for lib/source.ts.
export default createMDX({ macro: { include: ["lib/source.ts"] } })(nextConfig);
