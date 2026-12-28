// Browser tests against the real stack (support/stack.ts starts it). Run with `pnpm test:e2e`, in
// another browser engine with `E2E_BROWSER=firefox` or `webkit` (Safari's engine).
import { defineConfig, devices } from "@playwright/test";
import { WEB_URL } from "./support/ports.js";

const DEVICES = {
  chromium: devices["Desktop Chrome"], // and Edge, which has the same engine
  firefox: devices["Desktop Firefox"],
  webkit: devices["Desktop Safari"],
};
const browser = process.env["E2E_BROWSER"] ?? "chromium";
if (!Object.hasOwn(DEVICES, browser)) throw new Error(`E2E_BROWSER must be one of: ${Object.keys(DEVICES).join(", ")}`);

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
  use: {
    ...DEVICES[browser as keyof typeof DEVICES],
    baseURL: WEB_URL,
    actionTimeout: 30_000,
    // Playwright takes this picture whenever a page closes, in case the test failed, and adds a style of its
    // own for it. WebKit reports that our policy blocked it, which support/test.ts takes for a fault of the page.
    screenshot: browser === "webkit" ? "off" : "only-on-failure",
  },
});
