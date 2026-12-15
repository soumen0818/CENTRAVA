import "reflect-metadata";
import { NestFactory } from "@nestjs/core";
import { AppModule } from "./app.module.js";
import { configureApp } from "./bootstrap.js";
import { loadIndexerEnv } from "./config/env.js";

const env = loadIndexerEnv();
const app = await NestFactory.create(AppModule.register(env));
configureApp(app);
await app.listen(env.INDEXER_PORT);
