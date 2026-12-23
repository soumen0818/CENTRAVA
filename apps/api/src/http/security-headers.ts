// Security headers for every response. The API serves JSON, so the Content-Security-Policy forbids
// everything a browser could load or run from a response; the reference page sets its own, wider
// policy (see reference/api-reference.controller.ts).
import type { NextFunction, Request, RequestHandler, Response } from "express";
import helmet from "helmet";

export function securityHeaders(): RequestHandler[] {
  return [
    helmet({
      contentSecurityPolicy: {
        useDefaults: false,
        directives: {
          "default-src": ["'none'"],
          "base-uri": ["'none'"],
          "form-action": ["'none'"],
          "frame-ancestors": ["'none'"],
        },
      },
      // Matches `frame-ancestors 'none'` for browsers that only know the older header.
      xFrameOptions: { action: "deny" },
      // Browsers reach the API only through the dashboard's same-origin proxy (ADR-0015).
      crossOriginResourcePolicy: { policy: "same-origin" },
    }),
    // Responses carry tenant data: no browser, proxy or CDN may store them.
    (_request: Request, response: Response, next: NextFunction) => {
      response.setHeader("Cache-Control", "no-store");
      next();
    },
  ];
}
