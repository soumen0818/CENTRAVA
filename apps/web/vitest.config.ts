import { baseTestConfig } from "@centrava/config/vitest";
import { defineConfig } from "vitest/config";

export default defineConfig({
  // Next's tsconfig keeps JSX as is (`"jsx": "preserve"`, Next compiles it); tests compile it here.
  oxc: { jsx: { runtime: "automatic" } },
  test: {
    ...baseTestConfig,
    include: ["*.test.ts", "app/**/*.test.{ts,tsx}", "lib/**/*.test.ts", "components/**/*.test.tsx"],
    setupFiles: ["./test/setup.ts"],
  },
});
