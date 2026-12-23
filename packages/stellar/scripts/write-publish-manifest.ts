// Writes publish/package.json for the published @centrava/stellar (P3-T10): the public fields
// only, the runtime dependencies without any workspace or private package, and the exports of the
// tsdown build. Usage: node scripts/write-publish-manifest.ts <publish-dir>
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const outDir = process.argv[2];
if (outDir === undefined) throw new Error("usage: write-publish-manifest.ts <publish-dir>");

const source = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")) as {
  version: string;
  dependencies: Record<string, string>;
};

// Everything @centrava/* is bundled (tsdown.config.ts); only real npm packages stay.
const dependencies = Object.fromEntries(
  Object.entries(source.dependencies).filter(
    ([name, range]) => !name.startsWith("@centrava/") && !range.startsWith("workspace:"),
  ),
);

const manifest = {
  name: "@centrava/stellar",
  version: source.version,
  description:
    "Stellar deposit attribution building blocks: W/M address codec (CAP-84), random routing IDs, Stellar Asset Contract verification, a CAP-67 token event decoder and an RPC event source.",
  keywords: ["stellar", "soroban", "cap-84", "cap-67", "muxed-address", "w-address", "deposits", "sac"],
  homepage: "https://github.com/soumen0818/CENTRAVA/tree/main/packages/stellar#readme",
  bugs: { url: "https://github.com/soumen0818/CENTRAVA/issues" },
  repository: { type: "git", url: "git+https://github.com/soumen0818/CENTRAVA.git", directory: "packages/stellar" },
  license: "Apache-2.0", // ADR-0013; LICENSE is copied next to this manifest
  type: "module",
  sideEffects: false,
  engines: { node: ">=22.12.0" },
  types: "./dist/index.d.mts",
  exports: {
    ".": { types: "./dist/index.d.mts", default: "./dist/index.mjs" },
    "./testing": { types: "./dist/testing/index.d.mts", default: "./dist/testing/index.mjs" },
    "./package.json": "./package.json",
  },
  files: ["dist"],
  dependencies,
  publishConfig: { access: "public", provenance: true },
};

writeFileSync(join(outDir, "package.json"), `${JSON.stringify(manifest, null, 2)}\n`);
