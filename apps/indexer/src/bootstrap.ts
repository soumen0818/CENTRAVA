import type { INestApplication } from "@nestjs/common";

/** HTTP setup shared by `main.ts` and tests. The indexer serves only internal probes and metrics. */
export function configureApp(app: INestApplication): void {
  // Do not advertise the server framework in every response.
  app.getHttpAdapter().getInstance().disable("x-powered-by");
  app.enableShutdownHooks();
}
