// Browser tests against the real stack (support/stack.ts starts it). Run with `pnpm test:e2e`.
import { defineConfig, devices } from "@playwright/test";
import { WEB_URL } from "./support/ports.js";

const ci = process.env["CI"] !== undefined;

export default defineConfig({
  testDir: ".",
  globalSetup: "./support/stack.ts",
  outputDir: "../.playwright",
  // One stack, one client address: Better Auth allows 3 sign-ins per 10 seconds.
  workers: 1,
  forbidOnly: ci,
  retries: 0,
  timeout: 180_000,
  expect: { timeout: 15_000 },
  reporter: "list",
  use: { ...devices["Desktop Chrome"], baseURL: WEB_URL, actionTimeout: 30_000, screenshot: "only-on-failure" },
});
