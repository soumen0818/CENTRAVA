// Vitest settings for NestJS apps: SWC compiles TypeScript with legacy decorators and
// `emitDecoratorMetadata`, which NestJS dependency injection needs (esbuild cannot emit metadata).
import swc from "unplugin-swc";
import { baseTestConfig } from "./preset.js";

/** @returns {import('vitest/config').ViteUserConfig} */
export function nestVitestConfig() {
  return {
    plugins: [
      swc.vite({
        module: { type: "es6" },
        jsc: {
          target: "es2024",
          parser: { syntax: "typescript", decorators: true },
          transform: { legacyDecorator: true, decoratorMetadata: true },
        },
      }),
    ],
    test: { ...baseTestConfig },
  };
}
