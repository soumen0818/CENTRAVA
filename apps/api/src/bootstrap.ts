import type { NestApplicationOptions } from "@nestjs/common";
import type { NestExpressApplication } from "@nestjs/platform-express";
import { securityHeaders } from "./http/security-headers.js";

/** Largest accepted request body (docs/api/errors.md, `payload_too_large`). */
export const MAX_BODY_SIZE = "100kb";

/** Options for `NestFactory.create` and `createNestApplication`; Nest's own body parsers are off. */
export const APP_OPTIONS = { bodyParser: false } as const satisfies NestApplicationOptions;

/** HTTP setup shared by `main.ts` and tests, so tests exercise the real configuration. */
export function configureApp(app: NestExpressApplication, options: { trustProxy: false | number | string[] }): void {
  // Do not advertise the server framework in every response.
  app.disable("x-powered-by");
  // Which proxies may report the client address (`request.ip`, rate limits, sessions).
  app.set("trust proxy", options.trustProxy);
  // Express 5's default, set explicitly: `created[gte]=…` stays one flat key, never a nested object.
  app.set("query parser", "simple");
  app.use(...securityHeaders());
  // JSON only. URL-encoded and multipart bodies are not parsed, so they fail validation (415).
  app.useBodyParser("json", { limit: MAX_BODY_SIZE });
  app.enableShutdownHooks();
}
