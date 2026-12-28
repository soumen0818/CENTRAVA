// `pnpm demo`: the whole platform on this computer, connected to the public Stellar testnet, with one command.
// Needs Node.js, pnpm and Docker; no Rust and no Stellar CLI, because a vault is already deployed there.
// Creates .env when there is none, starts PostgreSQL, creates the tables and starts every app.
// Stop with Ctrl+C. `pnpm demo --reset` deletes the demo's database.
import { spawn, spawnSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { connect } from "node:net";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

/** Our vault on the testnet: docs/research/testnet-deployment.md. Anyone can watch it; only its keys can withdraw. */
const VAULT = "CBR2UPRHU5NAOYNSJGY32MC5TRKCOGDN26I6ZN2ZYF77EMV7DWFJYHOW";
const WEB = "http://localhost:3000";
const READY_URLS = [WEB, "http://localhost:4000/readyz", "http://localhost:4100/readyz"];
const PORTS = [3000, 3001, 4000, 4100, 4200, 9464];

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const envPath = join(root, ".env");

function stop(message: string): never {
  process.stderr.write(`\n${message}\n`);
  process.exit(1);
}

function run(command: string, args: string[], quiet = false): boolean {
  return spawnSync(command, args, { cwd: root, stdio: quiet ? "ignore" : "inherit" }).status === 0;
}

const compose = (...args: string[]) =>
  // A project of its own: never the database of `pnpm dev:infra`.
  run("docker", [
    ...["compose", "--project-name", "centrava-demo", "--env-file", ".env"],
    ...["-f", "infra/compose/docker-compose.yml", ...args],
  ]);

const isTaken = (port: number) =>
  new Promise<boolean>((done) => {
    const socket = connect({ port, host: "localhost" });
    socket.once("connect", () => {
      socket.destroy();
      done(true);
    });
    socket.once("error", () => done(false));
  });

if (!run("docker", ["compose", "version"], true))
  stop("Docker with Compose is needed. Is Docker installed and running?");

if (process.argv.includes("--reset")) {
  if (existsSync(envPath)) compose("down", "--volumes");
  process.exit(0);
}

if (!existsSync(envPath)) {
  if (!run("node", ["scripts/init-env.ts", "--testnet"])) stop("Could not create .env.");
  let port = 5432;
  while (await isTaken(port)) port += 1;
  const env = readFileSync(envPath, "utf8")
    .replace(/^POSTGRES_HOST_PORT=.*$/m, `POSTGRES_HOST_PORT=${port}`)
    .replaceAll("@localhost:5432/", `@localhost:${port}/`);
  writeFileSync(envPath, env);
}
if (!/^STELLAR_NETWORK=testnet$/m.test(readFileSync(envPath, "utf8"))) {
  stop("Your .env is not for the public testnet. Move it away and run `pnpm demo` again, or use `pnpm dev`.");
}
for (const port of PORTS) {
  if (await isTaken(port)) stop(`Port ${port} is in use. Stop the program that uses it, then run \`pnpm demo\` again.`);
}

if (!compose("up", "--detach", "--wait", "postgres")) stop("PostgreSQL did not start. The lines above say why.");
if (!run("pnpm", ["db:migrate"]) || !run("pnpm", ["db:assets"])) {
  stop("The database could not be prepared. After a new .env, run `pnpm demo --reset` first.");
}

const apps = spawn("pnpm", ["dev"], { cwd: root, stdio: "inherit" });
apps.once("exit", (code) => process.exit(code ?? 0));
for (const signal of ["SIGINT", "SIGTERM"] as const) process.on(signal, () => apps.kill(signal));

const isReady = async (url: string) => {
  try {
    return (await fetch(url, { signal: AbortSignal.timeout(20_000) })).ok;
  } catch {
    return false;
  }
};
for (const url of READY_URLS) {
  while (!(await isReady(url))) await new Promise((done) => setTimeout(done, 1_000));
}
process.stdout.write(`
────────────────────────────────────────────────────────────────────────
  Centrava is running, connected to the public Stellar testnet.

  1. Open ${WEB}/sign-up and create an account.
     No email is sent: the link to confirm it appears here, in this terminal.
  2. Sign in and name your organization. A setup guide opens.
  3. As vault address, paste
     ${VAULT}
     tick XLM and choose "Add vault".
  4. Choose "Create customer and address", then "Send test deposit".
     A real payment on the testnet is credited within seconds.

  Stop with Ctrl+C.
────────────────────────────────────────────────────────────────────────
`);
