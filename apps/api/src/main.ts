import "reflect-metadata";
import { type Registry, startMetricsServer, startTracing } from "@centrava/observability";
import { NestFactory } from "@nestjs/core";
import type { NestExpressApplication } from "@nestjs/platform-express";
import { Logger } from "nestjs-pino";
import { AppModule } from "./app.module.js";
import { APP_OPTIONS, configureApp } from "./bootstrap.js";
import { loadApiEnv } from "./config/env.js";
import { ShutdownRegistry } from "./lifecycle/shutdown-registry.js";
import { METRICS_REGISTRY } from "./metrics/tokens.js";

const env = loadApiEnv();
const tracing = await startTracing({ serviceName: "api", otlpEndpoint: env.OTEL_EXPORTER_OTLP_ENDPOINT });
const app = await NestFactory.create<NestExpressApplication>(AppModule.register(env), {
  ...APP_OPTIONS,
  bufferLogs: true,
});
app.useLogger(app.get(Logger));
configureApp(app, { trustProxy: env.TRUST_PROXY });

// Metrics are served on a separate internal-only port, never on the public API port.
const metricsServer = await startMetricsServer(app.get<Registry>(METRICS_REGISTRY), env.API_METRICS_PORT);
const shutdown = app.get(ShutdownRegistry);
shutdown.add(tracing.shutdown);
shutdown.add(() => new Promise<void>((resolve) => metricsServer.close(() => resolve())));
await app.listen(env.API_PORT);
