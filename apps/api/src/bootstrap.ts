import type { INestApplication } from "@nestjs/common";

/** HTTP setup shared by `main.ts` and tests, so tests exercise the real configuration. */
export function configureApp(app: INestApplication): void {
  // Public API lives under /v1; probes stay at the root for load balancers and orchestrators.
  app.setGlobalPrefix("v1", { exclude: ["healthz", "readyz"] });
  // Do not advertise the server framework in every response.
  app.getHttpAdapter().getInstance().disable("x-powered-by");
  app.enableShutdownHooks();
}
