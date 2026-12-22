import "reflect-metadata";
import { startTracing } from "@centrava/observability";
import { NestFactory } from "@nestjs/core";
import { Logger } from "nestjs-pino";
import { AppModule } from "./app.module.js";
import { configureApp } from "./bootstrap.js";
import { loadIndexerEnv } from "./config/env.js";
import { ShutdownRegistry } from "./lifecycle/shutdown-registry.js";

const env = loadIndexerEnv();
const tracing = await startTracing({ serviceName: "indexer", otlpEndpoint: env.OTEL_EXPORTER_OTLP_ENDPOINT });
const app = await NestFactory.create(AppModule.register(env, { streams: true }), { bufferLogs: true });
app.useLogger(app.get(Logger));
configureApp(app);
app.get(ShutdownRegistry).add(tracing.shutdown);
await app.listen(env.INDEXER_PORT);
