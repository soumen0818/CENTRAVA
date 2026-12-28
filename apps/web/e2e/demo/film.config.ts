// Records the product film and takes the README's pictures: `pnpm demo:film`. The same stack as the
// browser tests, so everything on screen really happens.
import { defineConfig, devices } from "@playwright/test";
import { WEB_URL } from "../support/ports.js";
import { SCALE, VIEW } from "./film.js";

export default defineConfig({
  testDir: ".",
  testMatch: "product.demo.ts",
  globalSetup: "../support/stack.ts",
  outputDir: "../../.playwright/film-test",
  workers: 1,
  timeout: 1_200_000,
  expect: { timeout: 45_000 },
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
