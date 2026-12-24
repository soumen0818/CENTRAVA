import "reflect-metadata";
import { startTracing } from "@centrava/observability";
import { NestFactory } from "@nestjs/core";
import { Logger } from "nestjs-pino";
import { AppModule } from "./app.module.js";
import { configureApp } from "./bootstrap.js";
import { loadWorkerEnv } from "./config/env.js";
import { ShutdownRegistry } from "./lifecycle/shutdown-registry.js";

const env = loadWorkerEnv();
const tracing = await startTracing({ serviceName: "worker", otlpEndpoint: env.OTEL_EXPORTER_OTLP_ENDPOINT });
const app = await NestFactory.create(
  AppModule.register(env, { webhooks: true, housekeeping: true, reconciliation: true }),
  {
    bufferLogs: true,
  },
);
app.useLogger(app.get(Logger));
configureApp(app);
app.get(ShutdownRegistry).add(tracing.shutdown);
await app.listen(env.WORKER_PORT);
