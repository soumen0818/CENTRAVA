import { baseTestConfig } from "@centrava/config/vitest";
import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    ...baseTestConfig,
    // Components render into a simulated browser DOM; plain-TypeScript tests run there too.
    environment: "jsdom",
    setupFiles: ["./test/setup.ts"],
  },
});
