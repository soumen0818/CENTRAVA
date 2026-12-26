import type { AppDatabase, AuthDatabase } from "@centrava/db";
import { type Registry, registerPoolMetrics, requestTracing } from "@centrava/observability";
import type { NestApplicationOptions } from "@nestjs/common";
import type { NestExpressApplication } from "@nestjs/platform-express";
import type { Request } from "express";
import { AUTH_DATABASE } from "./auth/tokens.js";
import { APP_DATABASE } from "./database/database.module.js";
import { securityHeaders } from "./http/security-headers.js";

import { httpMetrics, routeTemplate } from "./metrics/http-metrics.js";
import { METRICS_REGISTRY } from "./metrics/tokens.js";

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
  const registry = app.get<Registry>(METRICS_REGISTRY);
  app.use(
    requestTracing({ route: (request) => routeTemplate(request as Request) }),
    httpMetrics(registry),
    ...securityHeaders(),
  );
  registerPoolMetrics(registry, {
    app: () => app.get<AppDatabase>(APP_DATABASE).poolStats(),
    auth: () => app.get<AuthDatabase>(AUTH_DATABASE, { strict: false }).poolStats(),
  });
  // JSON only. URL-encoded and multipart bodies are not parsed, so they fail validation (415).
  app.useBodyParser("json", { limit: MAX_BODY_SIZE });
  app.enableShutdownHooks();
}
