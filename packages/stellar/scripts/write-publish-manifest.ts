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
  // Safety latch: the licence is not decided yet (ADR-0013, proposed Apache-2.0). npm refuses to
  // publish a private package; remove this line together with adding `license` and a LICENSE file.
  private: true,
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
  // Second latch, for publishing from publish/ (the intended way): npm runs prepublishOnly there
  // before every publish, dry runs included, and never on install. `pnpm pack` leaves it out of
  // the tarball, where `private` is the latch; `npm publish --dry-run` does not check `private`
  // (npm 11.21, V47), so this one is the latch that can be tested.
  scripts: {
    prepublishOnly:
      "node -e \"console.error('@centrava/stellar: publishing is blocked until the licence is decided (ADR-0013)'); process.exit(1)\"",
  },
  dependencies,
  publishConfig: { access: "public", provenance: true },
};

writeFileSync(join(outDir, "package.json"), `${JSON.stringify(manifest, null, 2)}\n`);
