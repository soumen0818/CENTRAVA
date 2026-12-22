// Publish build of @centrava/stellar (P3-T10, ADR-0018). Output: publish/dist, packed by
// scripts/pack-publish.sh. The monorepo itself keeps using the plain `tsc` build in dist/.
//
// @centrava/core is private, so the few parts this package uses (DomainError, Result) are bundled
// in; those modules have no dependencies. The only package the output may import is the Stellar SDK.
import { defineConfig } from "tsdown";

export default defineConfig({
  entry: { index: "src/index.ts", "testing/index": "src/testing/index.ts" },
  outDir: "publish/dist",
  format: "esm",
  platform: "node",
  // The Stellar SDK needs Node 22.12 or newer; so does this package.
  target: "node22.12",
  dts: true,
  sourcemap: true,
  clean: true,
  deps: {
    alwaysBundle: ["@centrava/core"],
    // Fails the build if anything else from node_modules would be bundled…
    onlyBundle: ["@centrava/core"],
    // …or if the output would import anything but the SDK (and Node built-ins).
    onlyImport: ["@stellar/stellar-sdk"],
    dts: { alwaysBundle: ["@centrava/core"] },
  },
});
