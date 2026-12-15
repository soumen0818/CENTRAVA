import type { INestApplication } from "@nestjs/common";

/** HTTP setup shared by `main.ts` and tests. The worker serves only internal probes and metrics. */
export function configureApp(app: INestApplication): void {
  app.enableShutdownHooks();
}
