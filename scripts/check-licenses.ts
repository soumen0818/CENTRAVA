// Licence check (ADR-0013), run by `pnpm lint`:
// 1. every workspace package declares the licence its folder requires, and the LICENSE files exist;
// 2. production dependencies carry licences compatible with the package that ships them:
//    Apache-2.0 packages (bundled into other people's code) accept permissive licences only;
//    AGPL-3.0 packages also accept weak copyleft (LGPL, MPL) and GPL-3.0-compatible licences.
// An unknown licence fails: a person reviews it and extends the lists below on purpose.
import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));

const APACHE_PACKAGES = new Set(["packages/core", "packages/sdk", "packages/stellar", "examples/merchant-node"]);
const LICENSE_FILES: Record<string, string> = {
  LICENSE: "GNU AFFERO GENERAL PUBLIC LICENSE",
  "packages/core/LICENSE": "Apache License",
  "packages/sdk/LICENSE": "Apache License",
  "packages/stellar/LICENSE": "Apache License",
  "contracts/LICENSE": "Apache License",
  "examples/merchant-node/LICENSE": "Apache License",
  "docs/LICENSE": "Attribution 4.0 International",
};

const PERMISSIVE = new Set([
  "MIT",
  "MIT-0",
  "ISC",
  "0BSD",
  "BSD-2-Clause",
  "BSD-3-Clause",
  "Apache-2.0",
  "BlueOak-1.0.0",
  "CC0-1.0",
  "Unlicense",
  "Python-2.0",
]);
// Fine inside the AGPL apps: weak copyleft, GPL-3.0-compatible copyleft, and data under CC BY.
const AGPL_COMPATIBLE = new Set([
  ...PERMISSIVE,
  "LGPL-2.1-or-later",
  "LGPL-3.0-only",
  "LGPL-3.0-or-later",
  "MPL-2.0",
  "GPL-3.0-only",
  "GPL-3.0-or-later",
  "AGPL-3.0-only",
  "AGPL-3.0-or-later",
  "CC-BY-4.0",
]);

// Fonts only: the SIL Open Font License lets fonts ship with software under any licence (the FSF
// lists it as fine for fonts). Reviewed for the dashboard's self-hosted Inter and Geist Mono
// (P7-T01); each font file carries its copyright and licence in its own metadata.
const FONT_LICENSES = new Set(["OFL-1.1"]);
const FONT_PACKAGE = /^@fontsource(-variable)?\//;

const problems: string[] = [];

function workspacePackages(): string[] {
  const dirs = ["."];
  for (const group of ["apps", "packages", "examples", "spikes"]) {
    for (const name of readdirSync(join(root, group))) {
      if (existsSync(join(root, group, name, "package.json"))) dirs.push(`${group}/${name}`);
    }
  }
  return dirs;
}

/**
 * True when an SPDX expression is acceptable: every part of an AND, any branch of an OR.
 * SPDX licence identifiers match in any letter case (`apache-2.0` is `Apache-2.0`).
 */
function acceptable(expression: string, allowed: ReadonlySet<string>): boolean {
  const names = new Set([...allowed].map((id) => id.toLowerCase()));
  const cleaned = expression.replace(/[()]/g, " ").trim();
  return cleaned
    .split(/\s+OR\s+/)
    .some((branch) => branch.split(/\s+AND\s+/).every((id) => names.has(id.trim().toLowerCase())));
}

for (const [file, firstWords] of Object.entries(LICENSE_FILES)) {
  const path = join(root, file);
  if (!existsSync(path)) problems.push(`${file} is missing`);
  else if (!readFileSync(path, "utf8").trimStart().startsWith(firstWords)) {
    problems.push(`${file} does not start with "${firstWords}"`);
  }
}

for (const dir of workspacePackages()) {
  const manifest = JSON.parse(readFileSync(join(root, dir, "package.json"), "utf8")) as {
    name: string;
    license?: string;
  };
  const apache = APACHE_PACKAGES.has(dir);
  const expected = apache ? "Apache-2.0" : "AGPL-3.0-only";
  if (manifest.license !== expected) {
    problems.push(`${dir}/package.json: license is ${manifest.license ?? "missing"}, expected ${expected}`);
  }
  if (dir === ".") continue;
  const output = execFileSync("pnpm", ["--filter", manifest.name, "licenses", "list", "--prod", "--json"], {
    cwd: root,
    encoding: "utf8",
  });
  const byLicense = (output.trim() === "" ? {} : JSON.parse(output)) as Record<string, { name: string }[]>;
  const allowed = apache ? PERMISSIVE : AGPL_COMPATIBLE;
  for (const [license, packages] of Object.entries(byLicense)) {
    if (acceptable(license, allowed)) continue;
    if (!apache && FONT_LICENSES.has(license) && packages.every((p) => FONT_PACKAGE.test(p.name))) continue;
    const names = packages.map((p) => p.name).join(", ");
    problems.push(`${manifest.name} (${expected}) depends on ${names} under ${license}`);
  }
}

if (problems.length > 0) {
  console.error(`licence check failed:\n- ${problems.join("\n- ")}`);
  process.exit(1);
}
console.log("licences: every package declares its licence; all production dependencies are compatible");
