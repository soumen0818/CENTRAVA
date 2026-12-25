// Writes the generated API contract files: `packages/schemas/openapi.json`, `docs/api/errors.md` and the
// documentation site's error page. With `--check` it writes nothing and fails when a file is out of date
// (CI runs this, so the committed contract always matches the code).
import { readFile, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { renderErrorCatalogueMarkdown, renderErrorCatalogueMdx } from "../errors/catalogue-markdown.js";
import { buildOpenApiDocument } from "../openapi/document.js";

const packageRoot = fileURLToPath(new URL("../../", import.meta.url));
const targets = [
  { path: `${packageRoot}openapi.json`, content: `${JSON.stringify(buildOpenApiDocument(), null, 2)}\n` },
  { path: `${packageRoot}../../docs/api/errors.md`, content: renderErrorCatalogueMarkdown() },
  { path: `${packageRoot}../../apps/docs/content/docs/errors.mdx`, content: renderErrorCatalogueMdx() },
];

const check = process.argv.includes("--check");
let stale = 0;
for (const target of targets) {
  const current = await readFile(target.path, "utf8").catch(() => undefined);
  if (current === target.content) continue;
  if (check) {
    stale++;
    process.stderr.write(`out of date: ${target.path}\n`);
  } else {
    await writeFile(target.path, target.content);
    process.stdout.write(`wrote ${target.path}\n`);
  }
}
if (stale > 0) {
  process.stderr.write("Run `pnpm api:contract` and commit the result.\n");
  process.exitCode = 1;
} else if (check) {
  process.stdout.write("API contract files are up to date.\n");
}
