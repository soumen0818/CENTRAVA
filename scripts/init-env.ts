// Create a local .env from .env.example, replacing every `replace-with-<name>` placeholder with a
// random value. The same placeholder always gets the same value, so a password used in several
// URLs stays consistent. Refuses to overwrite an existing .env unless --force is given.
// --testnet points it at the public Stellar testnet instead of the private network of `pnpm dev:infra`.
// Usage: pnpm env:init [--testnet] [--force]
import { randomBytes } from "node:crypto";
import { readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const examplePath = join(root, ".env.example");
const envPath = join(root, ".env");
const force = process.argv.includes("--force");
const testnet = process.argv.includes("--testnet");

const TESTNET = {
  STELLAR_NETWORK: "testnet",
  STELLAR_RPC_URLS: "https://soroban-testnet.stellar.org",
  STELLAR_NETWORK_PASSPHRASE: "Test SDF Network ; September 2015",
};

const generated = new Map<string, string>();
let output = readFileSync(examplePath, "utf8").replace(/replace-with-[a-z0-9-]+/g, (token) => {
  let value = generated.get(token);
  if (value === undefined) {
    value = randomBytes(32).toString("hex"); // hex is safe inside URLs and shell values
    generated.set(token, value);
  }
  return value;
});
if (testnet) {
  for (const [name, value] of Object.entries(TESTNET)) {
    const line = new RegExp(`^${name}=.*$`, "m");
    if (!line.test(output)) throw new Error(`.env.example has no ${name}`);
    output = output.replace(line, `${name}=${value}`);
  }
}

if (force) {
  // Write a new file, then atomically replace .env: the result always has mode 600, even if the
  // old .env had looser permissions, and there is never a half-written .env.
  const tmpPath = `${envPath}.${process.pid}.tmp`;
  writeFileSync(tmpPath, output, { mode: 0o600, flag: "wx" });
  renameSync(tmpPath, envPath);
} else {
  // "wx" creates the file only if it does not exist, in one step (no check-then-write race).
  try {
    writeFileSync(envPath, output, { mode: 0o600, flag: "wx" });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "EEXIST") {
      console.error(".env already exists; not overwriting. Use `pnpm env:init --force` to regenerate it.");
      process.exit(1);
    }
    throw error;
  }
}
console.log(
  `Created .env for the ${testnet ? "public Stellar testnet" : "private local network"} with ${generated.size} generated local secrets (file mode 600). Do not commit it.`,
);
