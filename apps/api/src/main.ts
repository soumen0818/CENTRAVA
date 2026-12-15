import "reflect-metadata";
import { NestFactory } from "@nestjs/core";
import { AppModule } from "./app.module.js";
import { configureApp } from "./bootstrap.js";
import { loadApiEnv } from "./config/env.js";

const env = loadApiEnv();
const app = await NestFactory.create(AppModule.register(env));
configureApp(app);
await app.listen(env.API_PORT);
