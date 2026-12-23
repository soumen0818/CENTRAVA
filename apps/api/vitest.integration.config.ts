// Integration tests: the real API (Nest + Better Auth) against a throw-away PostgreSQL in Docker
// (`pnpm test:integration`). SWC is needed for Nest's decorator metadata, as in the unit tests.
import { integrationTestConfig } from "@centrava/config/vitest";
import { nestVitestConfig } from "@centrava/config/vitest/nestjs";
import { defineConfig } from "vitest/config";

export default defineConfig({ ...nestVitestConfig(), test: integrationTestConfig });
