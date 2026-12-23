// The API reference: `/v1/openapi.json` (the generated contract) and `/v1/reference` (Scalar).
// Scalar is loaded from jsDelivr pinned to an exact version with Subresource Integrity, so the
// browser refuses any other file; the page's policy allows no other script, and network requests
// only to this server (no telemetry, no AI agent, no third-party proxy).
import { buildOpenApiDocument, type OpenApiDocument } from "@centrava/schemas";
import { Controller, Get, Res } from "@nestjs/common";
import type { Response } from "express";
import { Public } from "../auth/access.js";
import { WithoutContract } from "../http/route.js";

/** Pinned build of `@scalar/api-reference` (dist/browser/standalone.js, MIT). */
export const SCALAR_VERSION = "1.89.0";
export const SCALAR_SCRIPT_URL = `https://cdn.jsdelivr.net/npm/@scalar/api-reference@${SCALAR_VERSION}/dist/browser/standalone.js`;
/** sha384 of that file, checked against the npm tarball (verification log V58). */
export const SCALAR_SCRIPT_INTEGRITY = "sha384-xe2T/vWpnA8/GyHv6E94/qAF/Ajwj9UzVI2Q5fRon0voFzu5RRIIc+3+XDsFp5zB";

export const REFERENCE_CSP = [
  "default-src 'none'",
  "script-src https://cdn.jsdelivr.net",
  // Scalar's components inject their styles at runtime.
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data:",
  "font-src 'self' data:",
  "connect-src 'self'",
  "base-uri 'none'",
  "form-action 'none'",
  "frame-ancestors 'none'",
].join("; ");

const SCALAR_CONFIGURATION = {
  url: "/v1/openapi.json",
  telemetry: false,
  agent: { disabled: true },
  hideClientButton: false,
  showDeveloperTools: "never",
  documentDownloadType: "json",
};

function escapeAttribute(value: string): string {
  return value.replaceAll("&", "&amp;").replaceAll('"', "&quot;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
}

export function renderReferencePage(): string {
  return [
    "<!doctype html>",
    '<html lang="en">',
    "<head>",
    '<meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width, initial-scale=1">',
    '<meta name="robots" content="noindex">',
    "<title>Centrava API reference</title>",
    "</head>",
    "<body>",
    `<script id="api-reference" type="application/json" data-configuration="${escapeAttribute(JSON.stringify(SCALAR_CONFIGURATION))}"></script>`,
    `<script src="${SCALAR_SCRIPT_URL}" integrity="${SCALAR_SCRIPT_INTEGRITY}" crossorigin="anonymous"></script>`,
    "</body>",
    "</html>",
    "",
  ].join("\n");
}

@Controller()
export class ApiReferenceController {
  private readonly document: OpenApiDocument = buildOpenApiDocument();
  private readonly page = renderReferencePage();

  @Get("/v1/openapi.json")
  @WithoutContract("serves the contract itself")
  @Public("the API contract is public documentation")
  openApi(): OpenApiDocument {
    return this.document;
  }

  @Get("/v1/reference")
  @WithoutContract("HTML page, not a JSON endpoint")
  @Public("the API reference is public documentation")
  reference(@Res() response: Response): void {
    response.setHeader("Content-Security-Policy", REFERENCE_CSP);
    response.type("html").send(this.page);
  }
}
