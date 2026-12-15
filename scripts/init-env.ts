// Create a local .env from .env.example, replacing every `replace-with-<name>` placeholder with a
// random value. The same placeholder always gets the same value, so a password used in several
// URLs stays consistent. Refuses to overwrite an existing .env unless --force is given.
// Usage: pnpm env:init [--force]
import { randomBytes } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const examplePath = join(root, ".env.example");
const envPath = join(root, ".env");
const force = process.argv.includes("--force");

if (existsSync(envPath) && !force) {
  console.error(".env already exists; not overwriting. Use `pnpm env:init --force` to regenerate it.");
  process.exit(1);
}

const generated = new Map<string, string>();
const output = readFileSync(examplePath, "utf8").replace(/replace-with-[a-z0-9-]+/g, (token) => {
  let value = generated.get(token);
  if (value === undefined) {
    value = randomBytes(32).toString("hex"); // hex is safe inside URLs and shell values
    generated.set(token, value);
  }
  return value;
});

writeFileSync(envPath, output, { mode: 0o600 });
console.log(`Created .env with ${generated.size} generated local secrets (file mode 600). Do not commit it.`);
