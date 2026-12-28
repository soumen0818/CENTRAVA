// Records the demo of the MVP's Definition of Done: `pnpm demo:record` (docs/product/mvp-acceptance.md).
// The same stack as the browser tests, so everything on screen really happens.
import { defineConfig, devices } from "@playwright/test";
import { WEB_URL } from "../support/ports.js";
import { SCALE, VIEW } from "./recorder.js";

export default defineConfig({
  testDir: ".",
  testMatch: "mvp.demo.ts",
  globalSetup: "../support/stack.ts",
  outputDir: "../../.playwright/demo-test",
  workers: 1,
  timeout: 900_000,
  expect: { timeout: 30_000 },
  reporter: "list",
  use: {
    ...devices["Desktop Chrome"],
    baseURL: WEB_URL,
    actionTimeout: 30_000,
    // Frames come in the browser's real pixels: an emulated scale would give small, blurred ones.
    viewport: null,
    deviceScaleFactor: undefined,
    launchOptions: { args: [`--force-device-scale-factor=${SCALE}`, `--window-size=${VIEW.width},${VIEW.height}`] },
    colorScheme: "light",
  },
});
