import { baseTestConfig } from "@centrava/config/vitest";
import { defineConfig } from "vitest/config";

export default defineConfig({ test: { ...baseTestConfig, include: ["app/**/*.test.ts", "lib/**/*.test.ts"] } });
