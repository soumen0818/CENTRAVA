import "reflect-metadata";
import { NestFactory } from "@nestjs/core";
import { AppModule } from "./app.module.js";
import { configureApp } from "./bootstrap.js";
import { loadWorkerEnv } from "./config/env.js";

const env = loadWorkerEnv();
const app = await NestFactory.create(AppModule.register(env));
configureApp(app);
await app.listen(env.WORKER_PORT);
